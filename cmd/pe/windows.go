package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"

	"rescue.local/app/internal/link"
)

var kernel = syscall.NewLazyDLL("kernel32.dll")

func ptr(s string) *uint16 { v, _ := syscall.UTF16PtrFromString(s); return v }

func isPE() bool {
	var h syscall.Handle
	if syscall.RegOpenKeyEx(syscall.HKEY_LOCAL_MACHINE, ptr(`SYSTEM\CurrentControlSet\Control\MiniNT`), 0, syscall.KEY_READ, &h) != nil {
		return false
	}
	syscall.RegCloseKey(h)
	return true
}
func uefi() bool {
	f := kernel.NewProc("GetFirmwareType")
	var t uint32
	if f.Find() != nil {
		return false
	}
	ok, _, _ := f.Call(uintptr(unsafe.Pointer(&t)))
	return ok != 0 && t == 2
}

type volume struct {
	name, letter, fs                                     string
	disk, part                                           uint32
	deviceKnown                                          bool
	located, esp, gpt, basic, usb, unknownBus, removable bool
}
type Target struct{ win, esp, usb volume }

func (t Target) key() string { return fmt.Sprintf("%+v/%+v/%+v", t.win, t.esp, t.usb) }
func (v volume) label() string {
	p := "未编号"
	if v.located {
		p = fmt.Sprintf("磁盘 %d / 分区 %d", v.disk, v.part)
	}
	if v.letter != "" {
		p += " / " + v.letter
	} else {
		p += " / 无盘符"
	}
	if v.esp {
		p += " / EFI"
	} else if v.gpt {
		p += " / GPT"
	}
	if v.fs != "" {
		p += " / " + v.fs
	} else {
		p += " / 文件系统不可读（可能已锁定）"
	}
	if v.usb {
		p += " / USB"
	}
	return p
}
func volumeOf(root string) string {
	var buf [128]uint16
	p := ptr(root)
	ok, _, _ := kernel.NewProc("GetVolumeNameForVolumeMountPointW").Call(uintptr(unsafe.Pointer(p)), uintptr(unsafe.Pointer(&buf[0])), 128)
	if ok == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:])
}
func letters() map[string]string {
	out := map[string]string{}
	mask, _, _ := kernel.NewProc("GetLogicalDrives").Call()
	for i := 0; i < 26; i++ {
		if mask&(1<<i) == 0 {
			continue
		}
		root := string(rune('A'+i)) + `:\`
		dt, _, _ := kernel.NewProc("GetDriveTypeW").Call(uintptr(unsafe.Pointer(ptr(root))))
		if dt != 2 && dt != 3 {
			continue
		}
		v := volumeOf(root)
		if v != "" {
			out[strings.ToLower(v)] = root[:2]
		}
	}
	return out
}
func describe(name, letter string) volume {
	v := volume{name: name, letter: letter, unknownBus: true}
	dt, _, _ := kernel.NewProc("GetDriveTypeW").Call(uintptr(unsafe.Pointer(ptr(name))))
	v.removable = dt == 2
	var fs [48]uint16
	ok, _, _ := kernel.NewProc("GetVolumeInformationW").Call(uintptr(unsafe.Pointer(ptr(name))), 0, 0, 0, 0, 0, uintptr(unsafe.Pointer(&fs[0])), 48)
	if ok != 0 {
		v.fs = syscall.UTF16ToString(fs[:])
	}
	h, err := syscall.CreateFile(ptr(strings.TrimSuffix(name, `\`)), 0, syscall.FILE_SHARE_READ|syscall.FILE_SHARE_WRITE, nil, syscall.OPEN_EXISTING, 0, 0)
	if err != nil {
		return v
	}
	defer syscall.CloseHandle(h)
	// STORAGE_DEVICE_NUMBER, PARTITION_INFORMATION_EX (x64), STORAGE_DEVICE_DESCRIPTOR.
	var buf [1024]byte
	var n uint32
	if syscall.DeviceIoControl(h, 0x2d1080, nil, 0, &buf[0], uint32(len(buf)), &n, nil) == nil && n >= 12 && binary.LittleEndian.Uint32(buf[:]) == 7 {
		v.disk = binary.LittleEndian.Uint32(buf[4:8])
		v.part = binary.LittleEndian.Uint32(buf[8:12])
		v.deviceKnown = v.disk != 0xffffffff
		v.located = v.deviceKnown && v.part > 0 && v.part != 0xffffffff
	}
	if syscall.DeviceIoControl(h, 0x70048, nil, 0, &buf[0], uint32(len(buf)), &n, nil) == nil && n >= 48 && binary.LittleEndian.Uint32(buf[:4]) == 1 {
		v.gpt = true
		typ := fmt.Sprintf("%x", buf[32:48])
		v.esp = typ == "28732ac11ff8d211ba4b00a0c93ec93b"
		v.basic = typ == "a2a0d0ebe5b9334487c068b6b72699c7"
		if v.part != binary.LittleEndian.Uint32(buf[24:28]) {
			v.located = false
		}
	}
	var q [12]byte
	if syscall.DeviceIoControl(h, 0x2d1400, &q[0], 12, &buf[0], uint32(len(buf)), &n, nil) == nil && n >= 32 {
		bus := binary.LittleEndian.Uint32(buf[28:32])
		v.usb = bus == 7
		v.unknownBus = bus == 0
	}
	return v
}
func volumes() ([]volume, error) {
	byname := letters()
	var buf [128]uint16
	h, _, e := kernel.NewProc("FindFirstVolumeW").Call(uintptr(unsafe.Pointer(&buf[0])), 128)
	if h == ^uintptr(0) {
		return nil, e
	}
	defer kernel.NewProc("FindVolumeClose").Call(h)
	out := []volume{}
	for {
		name := syscall.UTF16ToString(buf[:])
		if strings.HasPrefix(name, `\\?\Volume{`) {
			v := describe(name, byname[strings.ToLower(name)])
			if v.located || v.letter != "" || v.esp {
				out = append(out, v)
			}
		}
		ok, _, err := kernel.NewProc("FindNextVolumeW").Call(h, uintptr(unsafe.Pointer(&buf[0])), 128)
		if ok == 0 {
			if err != syscall.Errno(18) {
				return nil, err
			}
			break
		}
	}
	return out, nil
}

// untrusted offline directories must not redirect inspection or backup to other paths
func within(root, rel string) (os.FileInfo, error) {
	var fi os.FileInfo
	var err error
	for _, piece := range strings.Split(rel, `\`) {
		if piece == "" || piece == ".." || piece == "." || strings.Contains(piece, ":") {
			return nil, errors.New("路径无效")
		}
		root = filepath.Join(root, piece)
		attrs, e := syscall.GetFileAttributes(ptr(root))
		if e != nil {
			return nil, e
		}
		if attrs&syscall.FILE_ATTRIBUTE_REPARSE_POINT != 0 {
			return nil, errors.New("包含重解析点")
		}
		fi, err = os.Lstat(root)
		if err != nil {
			return nil, err
		}
	}
	return fi, nil
}
func present(root, rel string) bool {
	f, e := within(root, rel)
	return e == nil && f.Mode().IsRegular() && f.Size() > 0
}
func drive(v volume) string { return v.letter + `\` }

// Only fixed paths are checked. No event log content or user-chosen paths leave PE.
func checkFile(root, rel string) string {
	f, e := within(root, rel)
	if errors.Is(e, os.ErrNotExist) {
		return rel + " · 未找到"
	}
	if e != nil || !f.Mode().IsRegular() {
		return rel + " · 无法读取元信息"
	}
	if f.Size() == 0 {
		return rel + " · 空文件"
	}
	return fmt.Sprintf("%s · %d 字节", rel, f.Size())
}
func space(v volume) string {
	var free, total uint64
	ok, _, _ := kernel.NewProc("GetDiskFreeSpaceExW").Call(uintptr(unsafe.Pointer(ptr(v.name))), uintptr(unsafe.Pointer(&free)), uintptr(unsafe.Pointer(&total)), 0)
	if ok == 0 {
		return v.label() + " · 容量不可读"
	}
	return fmt.Sprintf("%s · 可用 %d MiB / 共 %d MiB", v.label(), free>>20, total>>20)
}
func inventory(op string) (Target, link.Report) {
	r := link.Report{Op: op, OK: true}
	var t Target
	all, e := volumes()
	if e != nil {
		return t, link.Failure(op, "无法枚举卷："+e.Error())
	}
	if uefi() {
		r.Facts = append(r.Facts, "PE 以 UEFI 启动")
	} else {
		r.Facts = append(r.Facts, "未确认 UEFI 模式，只读检查")
	}
	exe, _ := os.Executable()
	host := strings.ToUpper(filepath.VolumeName(os.Getenv("SystemRoot")))
	stick := strings.ToUpper(filepath.VolumeName(exe))
	var wins, esps []volume
	for _, v := range all {
		if v.letter == stick {
			t.usb = v
		}
	}
	isStick := func(v volume) bool {
		return t.usb.deviceKnown && v.deviceKnown && (t.usb.usb || t.usb.removable) && v.disk == t.usb.disk
	}
	for _, v := range all {
		if op == "volumes" || op == "space" {
			if op == "space" {
				r.Facts = append(r.Facts, space(v))
			} else {
				r.Facts = append(r.Facts, v.label())
			}
			continue
		}
		// A GPT rescue stick may have its own ESP. Never target the media we booted from.
		if isStick(v) {
			continue
		}
		if v.esp {
			esps = append(esps, v)
		}
		if (v.letter != "" && (v.letter == host || v.letter == stick || v.letter == "X:")) || v.fs != "NTFS" {
			continue
		}
		path := v.name
		hive := present(path, `Windows\System32\config\SYSTEM`)
		loader := present(path, `Windows\System32\winload.efi`)
		kernelOK := present(path, `Windows\System32\ntoskrnl.exe`)
		if hive || loader || kernelOK {
			r.Facts = append(r.Facts, fmt.Sprintf("%s / SYSTEM=%t winload.efi=%t 内核=%t", v.label(), hive, loader, kernelOK))
			wins = append(wins, v)
		}
	}
	if op == "space" {
		r.Summary = "读取本地卷的可用空间，未更改分区"
		return t, r
	}
	if op == "volumes" {
		r.Summary = fmt.Sprintf("枚举到 %d 个本地卷；不可读不代表文件丢失", len(all))
		return t, r
	}
	if len(wins) != 1 {
		r.Summary = fmt.Sprintf("发现 %d 个候选 Windows，无法唯一确定。请检查盘符、存储驱动及加密锁定情况。", len(wins))
		return t, r
	}
	w := wins[0]
	t.win = w
	if w.letter == "" {
		r.Summary = "发现一个无盘符的候选 Windows 卷，需现场确认。只允许诊断。"
		return t, r
	}
	r.Summary = "候选系统 " + w.letter + `\Windows`
	if op == "windows" {
		return t, r
	}
	if op == "sources" {
		r.Summary = "检查原系统的引导源文件和 PE 自带工具"
		for _, rel := range []string{`Windows\System32\config\BCD-Template`, `Windows\Boot\EFI\bootmgfw.efi`, `Windows\System32\winload.efi`} {
			r.Facts = append(r.Facts, checkFile(w.name, rel))
		}
		for _, rel := range []string{`System32\bcdboot.exe`, `System32\bcdedit.exe`} {
			r.Facts = append(r.Facts, "PE "+checkFile(os.Getenv("SystemRoot"), rel))
		}
		return t, r
	}
	if op == "logs" {
		r.Summary = "仅检查日志是否存在和大小。没有日志不能说明启动正常或异常"
		for _, rel := range []string{`Windows\System32\LogFiles\Srt\SrtTrail.txt`, `Windows\ntbtlog.txt`} {
			r.Facts = append(r.Facts, checkFile(w.name, rel))
		}
		return t, r
	}
	if op != "boot" {
		return t, link.Failure("invalid", "未知检查")
	}
	block := func(s string) (Target, link.Report) { r.Summary = s; return t, r }
	if len(esps) != 1 {
		return block(fmt.Sprintf("排除已识别的工具 U 盘后，发现 %d 个 EFI 分区。为避免选错分区，仅允许诊断。", len(esps)))
	}
	v := esps[0]
	t.esp = v
	r.Facts = append(r.Facts, v.label())
	if !v.located || !w.located || w.disk != v.disk || !w.basic || !v.esp || v.fs != "FAT32" || v.removable || w.removable || w.usb || v.usb {
		return block("不能确认唯一、同盘的内置 GPT Windows 卷与 FAT32 EFI 分区")
	}
	if !present(v.name, `EFI\Microsoft\Boot\bootmgfw.efi`) {
		return block("未确认启动管理器存在或 EFI 不可读，请人工检查")
	}
	r.Facts = append(r.Facts, "bootmgfw.efi 存在")
	bcd, e := within(v.name, `EFI\Microsoft\Boot\BCD`)
	if e == nil {
		if !bcd.Mode().IsRegular() || bcd.Size() == 0 {
			return block("BCD 路径存在，但文件为空或类型异常。请人工核实，不会覆盖。")
		}
		r.Facts = append(r.Facts, fmt.Sprintf("BCD 已存在，大小为 %d 字节", bcd.Size()))
		return block("BCD 已存在，仍可能是条目或固件启动项异常。本工具不会覆盖现有 BCD。")
	}
	if !errors.Is(e, os.ErrNotExist) {
		return block("无法确认 BCD 缺失，可能是读取权限问题")
	}
	ents, e := os.ReadDir(filepath.Join(v.name, `EFI\Microsoft\Boot`))
	if e != nil {
		return block("EFI 目录不可枚举，停止写入")
	}
	for _, f := range ents {
		if strings.EqualFold(f.Name(), "BCD") {
			return block("BCD 文件存在或不可读，不会覆盖")
		}
	}
	r.Facts = append(r.Facts, "EFI 目录可读，BCD 文件缺失")
	if !uefi() {
		return block("本次 PE 未以 UEFI 模式启动，停止修复")
	}
	for _, rel := range []string{`Windows\System32\config\SYSTEM`, `Windows\System32\config\BCD-Template`, `Windows\System32\winload.efi`, `Windows\System32\ntoskrnl.exe`, `Windows\Boot\EFI\bootmgfw.efi`} {
		if !present(drive(w), rel) {
			return block("原系统关键文件缺失或不可读，停止修复：" + rel)
		}
	}
	if !t.usb.deviceKnown || t.usb.disk == v.disk || t.usb.letter == host || t.usb.letter == "" || (!t.usb.usb && !t.usb.removable) {
		return block("请从独立 USB 盘直接运行程序以保存备份。无法确认备份盘，禁止写入。")
	}
	if w.unknownBus || v.unknownBus {
		return block("无法确认目标存储设备的总线类型，停止修复")
	}
	for _, other := range all {
		if other.deviceKnown && other.disk == w.disk && other.basic && other.fs == "" {
			return block("目标盘还存在不可读的数据分区，请先排除加密和其他系统。")
		}
	}
	if !strings.EqualFold(volumeOf(drive(w)), w.name) || !strings.EqualFold(volumeOf(drive(t.usb)), t.usb.name) {
		return block("系统卷或 USB 盘符无法复核，仅允许诊断")
	}
	if !present(os.Getenv("SystemRoot"), `System32\bcdboot.exe`) || !present(os.Getenv("SystemRoot"), `System32\bcdedit.exe`) {
		return block("PE 缺少 BCDBoot 或 BCDEdit")
	}
	r.Eligible = true
	r.Summary = "发现 BCD 缺失，可申请备份后重建；尚未写入"
	r.Facts = append(r.Facts, "备份位置："+t.usb.letter+" 独立 USB 盘", "仅适合已核实的单系统；不修改固件启动项")
	return t, r
}
