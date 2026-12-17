// Josh OS runs this beside a private Matrix homeserver. Upstream owns login,
// reconnection and logout. The Android-facing API never takes a Google session.
package main

import (
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"go.mau.fi/mautrix-gmessages/pkg/connector"
	"go.mau.fi/mautrix-gmessages/pkg/libgm"
	pb "go.mau.fi/mautrix-gmessages/pkg/libgm/gmproto"
	"maunium.net/go/mautrix/bridgev2/matrix/mxmain"
	"os.josh/messages-bridge/linked"
	"os.josh/messages/gm"
)

var attach func(func(*connector.GMClient, any))

func main() {
	dir := os.Getenv("JOSH_MESSAGES_DATA")
	if dir == "" {
		dir = ".data"
	}
	if len(os.Args) == 2 && (os.Args[1] == "invite" || os.Args[1] == "revoke") {
		if err := admin(dir, os.Args[1]); err != nil {
			log.Fatal(err)
		}
		return
	}
	m := &mxmain.BridgeMain{Name: "josh-messages", Description: "Private Google Messages bridge for Josh OS", URL: "https://github.com/mautrix/gmessages", Version: "26.11", SemCalVer: true, Connector: &connector.GMConnector{}}
	m.InitVersion("unknown", "unknown", "unknown")
	m.PreInit()
	owner := os.Getenv("JOSH_MESSAGES_OWNER")
	if owner == "" || attach == nil {
		log.Fatal("Set JOSH_MESSAGES_OWNER and build with build.sh")
	}
	if err := os.MkdirAll(filepath.Join(dir, "claims"), 0700); err != nil {
		log.Fatal(err)
	}
	m.Init()
	var mu sync.Mutex
	var current *libgm.Client
	var link *gm.Connection
	lookup := func() (*connector.GMClient, string) {
		logins := m.Bridge.GetAllCachedUserLogins()
		if len(logins) != 1 || string(logins[0].UserMXID) != owner {
			return nil, ""
		}
		c, ok := logins[0].Client.(*connector.GMClient)
		if !ok || c == nil {
			return nil, ""
		}
		cli := c.Client
		if !cli.IsConnected() || !cli.IsLoggedIn() {
			return nil, ""
		}
		return c, digest(owner + "\x00" + string(logins[0].ID))
	}
	view, err := linked.New(filepath.Join(dir, "linked"), func() linked.Source {
		c, account := lookup()
		if c == nil || c.Client == nil || c.Client.AuthData == nil || c.Client.AuthData.PairingID == [16]byte{} {
			return linked.Source{}
		}
		return linked.Source{Identity: digest(account + "\x00" + c.Client.AuthData.PairingID.String()), Client: c.Client, SIMs: c.Meta.GetSIMs}
	})
	if err != nil {
		log.Print("Hosted Texts unavailable. Check the private linked directory.")
	}
	// Observe the existing client's message events. Never install a second
	// handler over mautrix's own handler or open a second Google session.
	attach(func(c *connector.GMClient, event any) {
		if string(c.UserLogin.UserMXID) != owner {
			return
		}
		if view != nil {
			view.Event(c.Client, event)
		}
		mu.Lock()
		defer mu.Unlock()
		if current != nil && current == c.Client {
			link.Event(event)
		}
	})
	fresh := false
	gateway := &gateway{dir: dir, lookup: func() *backend {
		c, account := lookup()
		if c == nil {
			return nil
		}
		cli := c.Client
		mu.Lock()
		defer mu.Unlock()
		if current != cli {
			current, link, fresh = cli, gm.New(), true
			link.Event(&pb.Settings{SIMCards: c.Meta.GetSIMs()})
		}
		return &backend{account: account, client: cli, link: link, fresh: &fresh}
	}}
	m.Start()
	var closeView func()
	if view != nil {
		closeView, err = view.Listen()
		if err != nil {
			log.Print("Hosted Texts unavailable. Check the private socket path.")
		}
	}
	addr := os.Getenv("JOSH_MESSAGES_LISTEN")
	if addr == "" {
		addr = "127.0.0.1:29341"
	}
	ip, _, err := net.SplitHostPort(addr)
	if err != nil || !net.ParseIP(ip).IsLoopback() {
		log.Fatal("The phone API requires a loopback address")
	}
	server := &http.Server{Addr: addr, Handler: gateway, ReadHeaderTimeout: 5 * time.Second, ReadTimeout: 15 * time.Second, WriteTimeout: 45 * time.Second, IdleTimeout: 45 * time.Second, MaxHeaderBytes: 8192}
	go func() {
		if err := server.ListenAndServe(); err != nil && err != http.ErrServerClosed {
			log.Fatal(err)
		}
	}()
	fmt.Println("Josh OS phone API listening on", addr)
	code := m.WaitForInterrupt()
	if closeView != nil {
		closeView()
	}
	server.Close()
	m.Stop()
	os.Exit(code)
}
