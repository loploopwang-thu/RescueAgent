package main

import (
	"os"
	"path/filepath"
	"rescue.local/app/internal/link"
	"testing"
)

func TestNoRealWrites(t *testing.T) {
	if isPE() {
		t.Skip("only in a development environment")
	}
	x := Engine{}
	for _, op := range []string{"repair", "volumes", "windows", "boot", "unknown"} {
		if x.Do(link.Request{Op: op}).OK {
			t.Fatal(op)
		}
	}
}
func TestRefusalAndReplay(t *testing.T) {
	x := Engine{Demo: true, Confirm: func(string) string { return "NO" }}
	ticket := x.Do(link.Request{Op: "boot"}).Ticket
	q := link.Request{Op: "repair", Ticket: ticket}
	if x.Do(q).OK {
		t.Fatal("refusal")
	}
	x.Confirm = func(string) string { return "YES" }
	if x.Do(q).OK {
		t.Fatal("replay")
	}
	q.Ticket = x.Do(link.Request{Op: "boot"}).Ticket
	if !x.Do(q).OK || x.Do(q).OK || x.Do(link.Request{Op: "boot"}).Eligible {
		t.Fatal("bad state")
	}
}
func TestBackup(t *testing.T) {
	d := t.TempDir()
	src := filepath.Join(d, "EFI")
	dst := filepath.Join(d, "backup")
	if e := os.MkdirAll(filepath.Join(src, "Microsoft", "Boot"), 0700); e != nil {
		t.Fatal(e)
	}
	rel := `Microsoft\Boot\bootmgfw.efi`
	if e := os.WriteFile(filepath.Join(src, rel), []byte("non-executable mock payload"), 0600); e != nil {
		t.Fatal(e)
	}
	if e := backupEFI(src, dst); e != nil {
		t.Fatal(e)
	}
	if !present(dst, rel) {
		t.Fatal("incomplete backup")
	}
	if e := backupEFI(src, dst); e == nil {
		t.Fatal("must not overwrite")
	}
}
func TestVolumeApi(t *testing.T) {
	drive := filepath.VolumeName(os.Getenv("SystemRoot"))
	name := volumeOf(drive + `\`)
	if name == "" {
		t.Skip("host volume metadata unavailable")
	}
	v := describe(name, drive)
	if v.fs == "" {
		t.Error("volume FS unavailable")
	}
	t.Logf("system volume only: fs=%s, identified=%v, GPT=%v, basic=%v, unknown bus=%v", v.fs, v.located, v.gpt, v.basic, v.unknownBus)
	if !present(name, `Windows\System32\ntoskrnl.exe`) {
		t.Error("volume GUID path check failed")
	}
}
