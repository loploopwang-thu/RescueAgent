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
	for _, op := range []string{"repair", "volumes", "windows", "boot", "space", "sources", "logs", "unknown"} {
		if x.Do(link.Request{Op: op}).OK {
			t.Fatal(op)
		}
	}
}
func TestRefusalAndReplay(t *testing.T) {
	x := Engine{ticket: "one-use"}
	if x.consume("wrong") || x.consume("one-use") || x.consume("") {
		t.Fatal("invalid or replayed request accepted")
	}
	x.ticket = "second"
	if !x.consume("second") || x.consume("second") {
		t.Fatal("token must be usable only once")
	}
	for _, op := range []string{"demo", "shell", "exec", "sftp", "format", "mount", ""} {
		if validOp(op) {
			t.Fatal(op)
		}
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
