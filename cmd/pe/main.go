package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"os"
	"rescue.local/app/internal/link"
	"strings"
	"syscall"
	"time"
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
func printReport(r link.Report) {
	fmt.Println(r.Summary)
	for _, fact := range r.Facts {
		fmt.Println("  ", fact)
	}
}
func main() {
	k := syscall.NewLazyDLL("kernel32.dll")
	k.NewProc("SetConsoleOutputCP").Call(65001)
	k.NewProc("SetConsoleCP").Call(65001)
	// Unavailable or empty media should be reported, not block inventory with pop-ups.
	k.NewProc("SetErrorMode").Call(1)
	fmt.Println("Rescue Agent 1.2  |  WinPE x64  |  SSH")
	defer input("按 Enter 退出 / Press Enter to exit. ")
	if len(os.Args) != 1 {
		fmt.Println("只支持直接启动 RescuePE.exe。")
		return
	}
	if !isPE() {
		fmt.Println("未检测到 WinPE。请先从已有的 WinPE x64 启动盘启动故障机。")
		return
	}
	fmt.Println("仅限设备所有者授权的可信局域网。现场确认前只允许读取诊断信息。")
	for {
		ips := addresses()
		fmt.Println("\n可用的故障机 IPv4 地址")
		for i, ip := range ips {
			fmt.Printf("  %d. %s\n", i+1, ip)
		}
		if len(ips) == 0 {
			fmt.Println("暂无可用内网地址，请检查网卡驱动、网线及网络初始化。")
		}
		addr := input("输入上列本机 IP 或编号启动 SSH，CHECK 只读自检，R 刷新，直接回车退出: ")
		if addr == "" {
			return
		}
		if strings.EqualFold(addr, "CHECK") {
			fmt.Println("本机只读检查，不连接网络，不进行修复。")
			for _, op := range []string{"volumes", "windows", "space", "sources", "logs", "boot"} {
				_, r := inventory(op)
				printReport(r)
			}
			continue
		}
		if strings.EqualFold(addr, "R") {
			continue
		}
		selected := ""
		for i, ip := range ips {
			if addr == ip || addr == fmt.Sprint(i+1) {
				selected = ip
				break
			}
		}
		if selected == "" {
			fmt.Println("请选择列表中的内网地址。")
			continue
		}
		if e := serve(selected); e != nil {
			fmt.Println("连接已结束。", e)
		}
		return
	}
}
func addresses() []string {
	var out []string
	ifaces, _ := net.InterfaceAddrs()
	for _, a := range ifaces {
		ip, _, _ := net.ParseCIDR(a.String())
		if link.Allowed(ip) {
			out = append(out, ip.String())
		}
	}
	return out
}
func serve(addr string) error {
	host, err := link.NewIdentity()
	if err != nil {
		return err
	}
	ln, err := net.Listen("tcp4", net.JoinHostPort(addr, link.Port))
	if err != nil {
		return err
	}
	defer ln.Close()
	fmt.Println("在工作机 A 填写以下 IP 和 B 码。每次启动都会更换密钥。")
	fmt.Printf("B IP     %s\nB CODE   %s\n", addr, link.Code(host.PublicKey()))
	fmt.Println("正在等待工作机连接。仅一次机会，最多 5 分钟。")
	ln.(*net.TCPListener).SetDeadline(time.Now().Add(5 * time.Minute))
	raw, e := ln.Accept()
	if e != nil {
		return e
	}
	ln.Close()
	defer raw.Close()
	peer := raw.RemoteAddr().(*net.TCPAddr).IP
	if !link.Allowed(peer) {
		return fmt.Errorf("已拒绝非内网地址")
	}
	fmt.Printf("收到来自 %s 的 SSH 请求。请核对工作机身份。\n", peer)
	return link.Serve(raw, host, func(code string) bool {
		supplied := input("输入工作机页面显示的 16 位 A 码，拒绝请按回车 / A CODE: ")
		return strings.EqualFold(strings.ReplaceAll(supplied, " ", ""), code)
	}, run)
}
func run(c io.ReadWriter) error {
	if !isPE() {
		return fmt.Errorf("环境检查失败")
	}
	if e := link.Write(c, link.Hello{Protocol: link.Version, Environment: "WinPE"}); e != nil {
		return e
	}
	fmt.Println("SSH 已连接。30 分钟后到期。修复期间请勿关闭程序、拔盘或断电。")
	eng := &Engine{Confirm: input}
	for {
		var q link.Request
		if e := link.Read(c, &q); e != nil {
			if e == io.EOF {
				return nil
			}
			return e
		}
		if q.Op == "ping" {
			if e := link.Write(c, link.Report{Op: "ping", OK: true}); e != nil {
				return e
			}
			continue
		}
		if !validOp(q.Op) {
			return fmt.Errorf("请求不受支持，已断开")
		}
		fmt.Printf("\n[%s] %s\n", time.Now().Format("15:04:05"), q.Op)
		r := eng.Do(q)
		printReport(r)
		if e := link.Write(c, r); e != nil {
			return e
		}
	}
}

type Engine struct {
	Confirm          func(string) string
	ticket, identity string
}

func validOp(op string) bool {
	switch op {
	case "volumes", "windows", "space", "sources", "logs", "boot", "repair":
		return true
	}
	return false
}
func (x *Engine) consume(token string) bool {
	t := x.ticket
	x.ticket = ""
	return t != "" && t == token
}
func (x *Engine) Do(req link.Request) link.Report {
	op := req.Op
	if !validOp(op) {
		return link.Failure("invalid", "不支持此请求")
	}
	if !isPE() {
		return link.Failure(op, "未检测到 WinPE")
	}
	if op == "repair" {
		if !x.consume(req.Ticket) {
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
