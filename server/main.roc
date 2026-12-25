app [main!] {
	pf: platform "./platform/main.roc",
	roc: "nightly-2026-12-24-34a1cb1",
}

import pf.Server
import "site.tar" as site : List(U8)

## Roclet's local server as a Roc app. The platform is the Zig server itself: it
## reads the command line, serves, and reports errors as the plain executable does.
main! : () => I32
main! = || Server.run!(site)
