package main

import (
	"bufio"
	"fmt"
	"net"
	"os"
	"strings"
	"syscall"
	"time"

	"rescue.local/app/internal/link"
)

var reader = bufio.NewReader(os.Stdin)

func input(s string) string {
	fmt.Print(s)
	v, e := reader.ReadString('\n')
	if e != nil && v == "" {
		return ""
	}
	return strings.TrimSpace(v)
}
func main() {
	k := syscall.NewLazyDLL("kernel32.dll")
	k.NewProc("SetConsoleOutputCP").Call(65001)
	k.NewProc("SetConsoleCP").Call(65001)
	fmt.Println("Rescue Agent  |  USB / WinPE x64  |  1.0")
	demo := len(os.Args) == 2 && os.Args[1] == "--demo"
	if demo {
		fmt.Println("【演练】只使用虚拟数据，不会扫描或修改系统。")
	} else if !isPE() {
		fmt.Println("未检测到 WinPE。正常 Windows 下禁用真实检查和修复。\n可在本机使用同目录的 Demo.cmd 进行演练。")
		input("按 Enter 关闭。")
		return
	} else {
		fmt.Println("WinPE 维护模式。只接受固定检查请求。修复需要在此窗口手动确认。")
	}
	ifaces, _ := net.InterfaceAddrs()
	for _, i := range ifaces {
		v, _, _ := net.ParseCIDR(i.String())
		if link.Allowed(v) && !v.IsLoopback() {
			fmt.Println("本机 / Local:", v)
		}
	}
	addr := input("输入工作机显示的局域网 IPv4（本机演练直接回车）: ")
	if demo && addr == "" {
		addr = "127.0.0.1"
	}
	if e := run(addr, demo); e != nil {
		fmt.Println("会话已结束：", e)
	}
	input("按 Enter 关闭。")
}
func run(addr string, demo bool) error {
	ip := net.ParseIP(addr)
	if !link.Allowed(ip) || (!demo && ip.IsLoopback()) {
		return fmt.Errorf("请输入工作机的内网 IPv4")
	}
	raw, e := net.DialTimeout("tcp4", net.JoinHostPort(ip.String(), link.Port), 10*time.Second)
	if e != nil {
		return fmt.Errorf("无法连接，请确认工作机已开始配对、网卡可用、网络互通。%v", e)
	}
	defer raw.Close()
	c := link.Client(raw)
	c.SetDeadline(time.Now().Add(3 * time.Minute))
	a, b, e := link.PairCodes(c)
	if e != nil {
		return e
	}
	fmt.Println("B 端配对码（请在工作机填入）:", b)
	if input("输入工作机页面显示的 A 端配对码: ") != a {
		return fmt.Errorf("配对码错误。请重新配对")
	}
	if e = link.Write(c, link.Hello{Protocol: link.Version, Demo: demo}); e != nil {
		return e
	}
	var ack link.Hello
	if link.Read(c, &ack) != nil || ack.Protocol != link.Version || ack.Demo != demo {
		return fmt.Errorf("配对未完成")
	}
	fmt.Println("配对成功。每次会话最多 30 分钟。关闭本窗口可结束会话。修复期间请勿关闭。")
	deadline := time.Now().Add(link.Lifetime)
	eng := &Engine{Demo: demo, Confirm: input}
	for {
		c.SetDeadline(deadline)
		var req link.Request
		if e = link.Read(c, &req); e != nil {
			return e
		}
		if req.Op == "ping" {
			if link.Write(c, link.Report{Op: "ping", OK: true}) != nil {
				return fmt.Errorf("连接中断")
			}
			continue
		}
		fmt.Printf("\n[%s] %s\n", time.Now().Format("15:04:05"), req.Op)
		res := eng.Do(req)
		fmt.Println(res.Summary)
		for _, v := range res.Facts {
			fmt.Println("  ", v)
		}
		if e = link.Write(c, res); e != nil {
			return e
		}
	}
}

type Engine struct {
	Demo             bool
	Confirm          func(string) string
	ticket, identity string
	restored         bool
}

func (x *Engine) Do(req link.Request) link.Report {
	op := req.Op
	if op != "volumes" && op != "windows" && op != "boot" && op != "repair" {
		return link.Failure("invalid", "不支持此请求")
	}
	if x.Demo {
		return x.mock(req)
	}
	if !isPE() {
		return link.Failure(op, "未检测到 WinPE")
	}
	if op == "repair" {
		ticket := x.ticket
		x.ticket = ""
		if ticket == "" || req.Ticket != ticket {
			return link.Failure(op, "修复凭据已失效，请重新诊断")
		}
		return x.fix()
	}
	x.ticket = ""
	target, r := inventory(op)
	if op == "boot" && r.Eligible && r.OK {
		x.ticket = link.Nonce(24)
		x.identity = target.key()
		r.Ticket = x.ticket
	}
	return r
}
func (x *Engine) mock(q link.Request) link.Report {
	r := link.Report{Op: q.Op, OK: true}
	t := x.ticket
	x.ticket = ""
	switch q.Op {
	case "volumes":
		r.Summary = "演练：发现 GPT 内置盘和 PE 启动盘"
		r.Facts = []string{"磁盘 0 / C: 资料 / D: NTFS / ESP FAT32", "磁盘 1 / U: 启动盘", "X: 正在运行的 PE"}
	case "windows":
		r.Summary = "演练：D: 为唯一候选 Windows"
		r.Facts = []string{"D: SYSTEM 及 winload.efi 可读"}
	case "boot":
		r.Summary = "演练：EFI 启动管理器存在，BCD 缺失"
		if x.restored {
			r.Summary = "演练：BCD 已恢复"
			return r
		}
		r.Eligible = true
		r.Ticket = link.Nonce(24)
		x.ticket = r.Ticket
		r.Facts = []string{"磁盘 0 / D: Windows / EFI 分区 1", "确认后仅更改内存中的模拟状态"}
	case "repair":
		if t == "" || q.Ticket != t || x.restored {
			return link.Failure(q.Op, "请求已过期")
		}
		if x.Confirm("演练：输入 YES 确认模拟修复，其他输入拒绝: ") != "YES" {
			return link.Failure(q.Op, "PE 端拒绝，未修改")
		}
		x.restored = true
		r.Summary = "演练：已模拟备份和修复，未读写磁盘"
	}
	return r
}
