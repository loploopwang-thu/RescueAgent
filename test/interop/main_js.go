// Portable TLS interoperability test only. No OS access and no real socket.
package main

import (
	"fmt"
	"net"
	"rescue.local/app/internal/link"
	"syscall/js"
	"time"
)

func main() {
	client, bridge := net.Pipe()
	defer client.Close()
	defer bridge.Close()
	client.SetDeadline(time.Now().Add(12 * time.Second))
	incoming := js.FuncOf(func(_ js.Value, args []js.Value) any {
		buf := make([]byte, args[0].Length())
		js.CopyBytesToGo(buf, args[0])
		// The JS host queues buffers until each write has been consumed.
		resume := args[1]
		go func() { bridge.Write(buf); resume.Invoke() }()
		return nil
	})
	defer incoming.Release()
	js.Global().Set("toGo", incoming)
	go func() {
		b := make([]byte, 32768)
		for {
			n, e := bridge.Read(b)
			if e != nil {
				return
			}
			out := js.Global().Get("Uint8Array").New(n)
			js.CopyBytesToJS(out, b[:n])
			js.Global().Call("toNode", out)
		}
	}()
	c := link.Client(client)
	a, b, e := link.PairCodes(c)
	if e != nil {
		panic(e)
	}
	if e := link.Write(c, link.Hello{Protocol: link.Version, Demo: true}); e != nil {
		panic(e)
	}
	var hello link.Hello
	if e := link.Read(c, &hello); e != nil || !hello.Demo || hello.Protocol != link.Version {
		panic("handshake response")
	}
	if !js.Global().Call("matches", a, b).Bool() {
		panic("pairing mismatch")
	}
	var q link.Request
	if e := link.Read(c, &q); e != nil || q.Op != "boot" {
		panic("request")
	}
	if e := link.Write(c, link.Report{Op: q.Op, OK: true, Summary: "虚拟报告"}); e != nil {
		panic(e)
	}
	var finish link.Request
	if e := link.Read(c, &finish); e != nil || finish.Op != "ping" {
		panic("no ack")
	}
	fmt.Println("Go / Node TLS 1.3 in-memory: codes, hello, report OK")
}
