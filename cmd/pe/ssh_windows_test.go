package main

import (
	"bufio"
	"fmt"
	"io"
	"net"
	"os/exec"
	"path/filepath"
	"testing"
	"time"

	"rescue.local/app/internal/link"
)

// Real SSH handshake on loopback. The Windows production gate must still
// reject a volume request outside WinPE. No disks are mounted or written.
func TestNativeSSH(t *testing.T) {
	if isPE() {
		t.Skip("test requires normal Windows")
	}
	node, err := exec.LookPath("node.exe")
	if err != nil {
		t.Skip("node not installed")
	}
	ln, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	ln.SetDeadline(time.Now().Add(8 * time.Second))
	host, err := link.NewIdentity()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, filepath.Join("..", "..", "test", "ssh-native.cjs"), fmt.Sprint(ln.Addr().(*net.TCPAddr).Port), link.Code(host.PublicKey()))
	out, err := cmd.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		t.Fatal(err)
	}
	defer cmd.Process.Kill()
	raw, err := ln.Accept()
	if err != nil {
		t.Fatal(err)
	}
	defer raw.Close()
	ln.Close()
	code, err := bufio.NewReader(out).ReadString('\n')
	if err != nil {
		t.Fatal(err)
	}
	e := link.Serve(raw, host, func(s string) bool { return s+"\n" == code }, func(channel io.ReadWriter) error {
		raw.SetDeadline(time.Now().Add(8 * time.Second))
		var q link.Request
		if err := link.Read(channel, &q); err != nil {
			return err
		}
		if q.Op != "volumes" {
			return fmt.Errorf("unexpected request")
		}
		r := (&Engine{}).Do(q)
		if r.OK || r.Eligible || r.Ticket != "" {
			return fmt.Errorf("WinPE gate failed")
		}
		if err := link.Write(channel, r); err != nil {
			return err
		}
		if err := link.Read(channel, &q); err != nil {
			return err
		}
		if q.Op != "finish" {
			return fmt.Errorf("client did not confirm")
		}
		return nil
	})
	if e != nil {
		t.Fatal(e)
	}
	if err := cmd.Wait(); err != nil {
		t.Fatal(err)
	}
}
