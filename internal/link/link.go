// Package link implements a single SSH subsystem for attended WinPE diagnostics.
// There are no command strings, path parameters, PTY, SFTP or forwarding handlers.
package link

import (
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"time"

	"golang.org/x/crypto/ssh"
)

const Port = "43217"
const Version = "Rescue/2"
const Subsystem = "rescue-agent-v2"
const Size = 65536
const Lifetime = 30 * time.Minute

type Hello struct {
	Protocol    string
	Environment string
}

type Request struct {
	Op     string
	Ticket string
}
type Report struct {
	Op       string
	OK       bool
	Summary  string
	Facts    []string
	Eligible bool
	Ticket   string `json:",omitempty"`
}

func Failure(op, msg string) Report { return Report{Op: op, Summary: msg} }
func Nonce(n int) string {
	b := make([]byte, n)
	if _, e := rand.Read(b); e != nil {
		panic(e)
	}
	return hex.EncodeToString(b)
}
func Write(w io.Writer, v any) error {
	data, e := json.Marshal(v)
	if e != nil {
		return e
	}
	if len(data) > Size {
		return errors.New("消息过大")
	}
	b := make([]byte, 4+len(data))
	binary.BigEndian.PutUint32(b, uint32(len(data)))
	copy(b[4:], data)
	n, e := w.Write(b)
	if e == nil && n != len(b) {
		return io.ErrShortWrite
	}
	return e
}
func Read(r io.Reader, v any) error {
	var h [4]byte
	if _, e := io.ReadFull(r, h[:]); e != nil {
		return e
	}
	n := binary.BigEndian.Uint32(h[:])
	if n == 0 || n > Size {
		return errors.New("消息长度无效")
	}
	b := make([]byte, n)
	if _, e := io.ReadFull(r, b); e != nil {
		return e
	}
	return json.Unmarshal(b, v)
}

func Allowed(ip net.IP) bool {
	return ip != nil && ip.To4() != nil && (ip.IsPrivate() || ip.IsLinkLocalUnicast()) && !ip.IsLoopback()
}

func NewIdentity() (ssh.Signer, error) {
	_, k, err := ed25519.GenerateKey(rand.Reader)
	if err != nil {
		return nil, err
	}
	return ssh.NewSignerFromKey(k)
}

// Short visual check of a freshly generated public key. SSH verifies the signature.
func Code(k ssh.PublicKey) string {
	h := sha256.Sum256(k.Marshal())
	return fmt.Sprintf("%X", h[:8])
}

func Serve(raw net.Conn, host ssh.Signer, approve func(string) bool, session func(io.ReadWriter) error) error {
	var accepted string
	asked := false
	cfg := &ssh.ServerConfig{
		MaxAuthTries:            2,
		PublicKeyAuthAlgorithms: []string{ssh.KeyAlgoED25519},
		PublicKeyCallback: func(m ssh.ConnMetadata, k ssh.PublicKey) (*ssh.Permissions, error) {
			if m.User() != "rescue" || k.Type() != ssh.KeyAlgoED25519 {
				return nil, errors.New("不支持的 SSH 身份")
			}
			if !asked {
				asked = true
				if approve(Code(k)) {
					accepted = string(k.Marshal())
				}
			}
			if accepted == "" || accepted != string(k.Marshal()) {
				return nil, errors.New("现场核验未通过")
			}
			return &ssh.Permissions{}, nil
		},
	}
	cfg.AddHostKey(host)
	if err := raw.SetDeadline(time.Now().Add(3 * time.Minute)); err != nil {
		return err
	}
	conn, channels, requests, e := ssh.NewServerConn(raw, cfg)
	if e != nil {
		return errors.New("SSH 身份核验失败、超时或对方已断开")
	}
	defer conn.Close()
	go ssh.DiscardRequests(requests)
	next, ok := <-channels
	if !ok {
		return errors.New("工作机未打开 SSH 会话")
	}
	if next.ChannelType() != "session" {
		_ = next.Reject(ssh.Prohibited, "session only")
		return errors.New("不允许该通道类型")
	}
	ch, reqs, e := next.Accept()
	if e != nil {
		return e
	}
	defer ch.Close()
	go func() {
		for other := range channels {
			_ = other.Reject(ssh.Prohibited, "single session")
		}
	}()
	req, ok := <-reqs
	var payload struct{ Name string }
	if !ok || req.Type != "subsystem" || ssh.Unmarshal(req.Payload, &payload) != nil || payload.Name != Subsystem {
		if ok {
			_ = req.Reply(false, nil)
		}
		return errors.New("只允许 Rescue Agent 2 协议")
	}
	if err := req.Reply(true, nil); err != nil {
		return err
	}
	go ssh.DiscardRequests(reqs)
	if err := raw.SetDeadline(time.Now().Add(Lifetime)); err != nil {
		return err
	}
	return session(ch)
}
