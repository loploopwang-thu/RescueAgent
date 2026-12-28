// In-memory SSH interoperability test. No Windows volume or repair code.
package main

import (
	"fmt"
	"io"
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
	host, e := link.NewIdentity()
	if e != nil {
		panic(e)
	}
	js.Global().Call("beginSSH", link.Code(host.PublicKey()))
	entered := false
	e = link.Serve(client, host, func(code string) bool {
		return js.Global().Call("verifyOperator", code).Bool()
	}, func(ch io.ReadWriter) error {
		entered = true
		if e := link.Write(ch, link.Hello{Protocol: link.Version, Environment: "interop-test"}); e != nil {
			return e
		}
		var q link.Request
		if e := link.Read(ch, &q); e != nil {
			return e
		}
		if q.Op != "ping" {
			return fmt.Errorf("unexpected operation")
		}
		if e := link.Write(ch, link.Report{Op: "ping", OK: true}); e != nil {
			return e
		}
		if e := link.Read(ch, &q); e != nil {
			return e
		}
		if q.Op != "finish" {
			return fmt.Errorf("missing confirmation")
		}
		return nil
	})
	if js.Global().Get("mustReject").Bool() {
		if entered || e == nil {
			panic("unexpected authorization")
		}
		fmt.Println("SSH rejected invalid identity")
		return
	}
	if e != nil {
		panic(e)
	}
	fmt.Println("SSH interop passed")
}
