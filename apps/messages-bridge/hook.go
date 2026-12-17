//go:build joshbridge

package main

import "go.mau.fi/mautrix-gmessages/pkg/connector"

func init() {
	attach = func(callback func(*connector.GMClient, any)) { connector.JoshObserve = callback }
}
