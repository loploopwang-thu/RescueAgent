// Package link defines a small, typed and length-bounded maintenance protocol.
// No command lines, file paths or upload/download operations exist on this wire.
package link

import (
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/binary"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"math/big"
	"net"
	"time"
)

const Port = "43217"
const Version = "Rescue/1"
const Size = 65536
const Lifetime = 30 * time.Minute

type Hello struct {
	Protocol string
	Demo     bool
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
	return ip != nil && ip.To4() != nil && (ip.IsLoopback() || ip.IsPrivate() || ip.IsLinkLocalUnicast())
}
func ServerTLS() (*tls.Config, error) {
	k, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, err
	}
	now := time.Now()
	tmpl := &x509.Certificate{SerialNumber: big.NewInt(1), NotBefore: now.Add(-time.Hour), NotAfter: now.Add(2 * time.Hour), KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth}}
	der, e := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &k.PublicKey, k)
	if e != nil {
		return nil, e
	}
	return &tls.Config{Certificates: []tls.Certificate{{Certificate: [][]byte{der}, PrivateKey: k}}, MinVersion: tls.VersionTLS13, SessionTicketsDisabled: true}, nil
}

// The ephemeral TLS session is unauthenticated until both operators compare
// the independent, direction-specific out-of-band codes on the two consoles.
// Codes are derived locally via the standard TLS exporter. Never transmit them.
func Client(conn net.Conn) *tls.Conn {
	return tls.Client(conn, &tls.Config{MinVersion: tls.VersionTLS13, InsecureSkipVerify: true})
}
func PairCodes(c *tls.Conn) (string, string, error) {
	if e := c.Handshake(); e != nil {
		return "", "", e
	}
	state := c.ConnectionState()
	b, e := state.ExportKeyingMaterial("EXPORTER-RescueAgent-Pair-v1", nil, 16)
	if e != nil {
		return "", "", e
	}
	code := func(b []byte) string { return fmt.Sprintf("%08d", binary.BigEndian.Uint64(b)%100000000) }
	return code(b), code(b[8:]), nil
}
