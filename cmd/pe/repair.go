package main

import (
	"context"
	"crypto/sha256"
	"errors"
	"fmt"
	"io"
	"io/fs"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"time"
	"unsafe"

	"rescue.local/app/internal/link"
)

func copyOne(src, dst string, sz int64) error {
	fin, e := os.Open(src)
	if e != nil {
		return e
	}
	defer fin.Close()
	fout, e := os.OpenFile(dst, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0600)
	if e != nil {
		return e
	}
	h := sha256.New()
	n, e := io.Copy(io.MultiWriter(h, fout), io.LimitReader(fin, sz+1))
	if e == nil {
		e = fout.Sync()
	}
	ce := fout.Close()
	if e != nil || ce != nil || n != sz {
		return errors.New("USB 备份未完成")
	}
	back, e := os.Open(dst)
	if e != nil {
		return e
	}
	defer back.Close()
	check := sha256.New()
	n, e = io.Copy(check, back)
	if e != nil || n != sz || string(check.Sum(nil)) != string(h.Sum(nil)) {
		return errors.New("备份校验失败")
	}
	return nil
}
func backupEFI(from, dir string) error {
	if e := os.Mkdir(dir, 0700); e != nil {
		return e
	}
	var count int
	var total int64
	return filepath.WalkDir(from, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		a, e := syscall.GetFileAttributes(ptr(path))
		if e != nil {
			return e
		}
		if a&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return errors.New("EFI 含重解析点，取消")
		}
		rel, e := filepath.Rel(from, path)
		if e != nil || !filepath.IsLocal(rel) {
			return errors.New("路径无效")
		}
		if rel == "." {
			return nil
		}
		target := filepath.Join(dir, rel)
		if d.IsDir() {
			return os.Mkdir(target, 0700)
		}
		fi, e := d.Info()
		if e != nil {
			return e
		}
		total += fi.Size()
		count++
		if count > 12000 || total > 1024*1024*1024 || !fi.Mode().IsRegular() {
			return errors.New("启动文件数量或大小异常")
		}
		return copyOne(path, target, fi.Size())
	})
}
func callPath(name, s string) error {
	p := ptr(s)
	ret, _, e := kernel.NewProc(name).Call(uintptr(unsafe.Pointer(p)))
	if ret == 0 {
		return e
	}
	return nil
}
func mount(v volume) (string, bool, error) {
	if v.letter != "" {
		if strings.EqualFold(volumeOf(drive(v)), v.name) {
			return drive(v), false, nil
		}
		return "", false, errors.New("EFI 盘符已变化")
	}
	mask, _, _ := kernel.NewProc("GetLogicalDrives").Call()
	if mask == 0 {
		return "", false, errors.New("盘符识别失败")
	}
	for i := 25; i >= 3; i-- {
		if mask&(1<<i) != 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		a, b := ptr(root), ptr(v.name)
		ok, _, e := kernel.NewProc("SetVolumeMountPointW").Call(uintptr(unsafe.Pointer(a)), uintptr(unsafe.Pointer(b)))
		if ok == 0 {
			return "", false, e
		}
		return root, true, nil
	}
	return "", false, errors.New("没有可用的临时盘符")
}
func (x *Engine) fix() (r link.Report) {
	fail := func(msg string) link.Report { return link.Failure("repair", msg) }
	t, report := inventory("boot")
	if !report.Eligible || t.key() != x.identity {
		return fail("磁盘状态发生变化，未写入")
	}
	fmt.Printf("\n申请重建引导。请逐项核对\n系统 %s\n引导 %s\n备份 %s\n", t.win.label(), t.esp.label(), t.usb.label())
	if t.esp.unknownBus || t.win.unknownBus {
		return fail("存储总线不确定，停止修复")
	}
	fmt.Println("会将现有 EFI 目录备份到独立 U 盘，然后让 BCDBoot 更新此 EFI 分区。不会设置 NVRAM。多系统、磁盘异常、加密卷未准备恢复密钥或没有重要文件备份时请拒绝。")
	answer := "REPAIR " + link.Nonce(3)
	until := time.Now().Add(2 * time.Minute)
	if x.Confirm("仅在确认目标和风险后输入 "+answer+" （2 分钟内，其他输入取消）: ") != answer || time.Now().After(until) {
		return fail("PE 端拒绝或超时，未写入")
	}
	t, report = inventory("boot")
	if !report.Eligible || t.key() != x.identity {
		return fail("目标变化，取消")
	}
	dir := filepath.Join(drive(t.usb), "RescueBackup-"+time.Now().Format("20060102-150405")+"-"+link.Nonce(3))
	fmt.Println("正在备份", dir)
	if e := backupEFI(filepath.Join(t.esp.name, "EFI"), dir); e != nil {
		fmt.Println("备份失败", e)
		return fail("备份或校验失败，未写入目标盘。请在 PE 查看原因")
	}
	if !present(dir, `Microsoft\Boot\bootmgfw.efi`) {
		return fail("备份不完整，停止写入")
	}
	t, report = inventory("boot")
	if !report.Eligible || t.key() != x.identity {
		return fail("目标变化，取消")
	}
	root, temporary, e := mount(t.esp)
	if e != nil {
		fmt.Println(e)
		return fail("无法挂载正确的 EFI 分区，未修复")
	}
	if temporary {
		defer func() {
			if !strings.EqualFold(volumeOf(root), t.esp.name) || callPath("DeleteVolumeMountPointW", root) != nil {
				r.Facts = append(r.Facts, "临时挂载点未能卸载："+root+"，请现场确认")
			}
		}()
	}
	if !strings.EqualFold(volumeOf(root), t.esp.name) || !strings.EqualFold(volumeOf(drive(t.win)), t.win.name) || !isPE() {
		return fail("盘符复核未通过")
	}
	if _, err := within(root, `EFI\Microsoft\Boot\BCD`); !errors.Is(err, os.ErrNotExist) {
		return fail("BCD 状态变化，停止操作")
	}
	system := filepath.Join(os.Getenv("SystemRoot"), "System32")
	run := func(bin string, args ...string) error {
		ctx, cancel := context.WithTimeout(context.Background(), 120*time.Second)
		defer cancel()
		cmd := exec.CommandContext(ctx, filepath.Join(system, bin), args...)
		cmd.Dir = system
		cmd.Stdout = os.Stdout
		cmd.Stderr = os.Stderr
		return cmd.Run()
	}
	r.Facts = []string{"已验证 USB 备份（对应原 EFI 目录）：" + dir, "未自动重启。不要在状态不明时反复执行。"}
	r.Op = "repair"
	fmt.Println("备份已校验，正在运行 BCDBoot。请勿关机或断电。")
	if err := run("bcdboot.exe", filepath.Join(drive(t.win), "Windows"), "/s", root[:2], "/f", "UEFI"); err != nil {
		r.Summary = "BCDBoot 未正常结束，可能已有写入。请检查 PE 窗口和备份。"
		return
	}
	store := filepath.Join(root, `EFI\Microsoft\Boot\BCD`)
	if !present(root, `EFI\Microsoft\Boot\BCD`) || !present(root, `EFI\Microsoft\Boot\bootmgfw.efi`) || run("bcdedit.exe", "/store", store, "/enum", "{bootmgr}") != nil || run("bcdedit.exe", "/store", store, "/enum", "{default}") != nil {
		r.Summary = "已运行 BCDBoot，复查未通过。保留 USB 备份，请人工检查。"
		return
	}
	r.OK = true
	r.Summary = "引导文件与 BCD 条目已复查。能否正常开机仍需重启验证。"
	return
}
