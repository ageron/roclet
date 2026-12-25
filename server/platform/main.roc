platform "roclet"
	requires { main! : () => I32 }
	exposes [Server]
	packages {}
	provides { "roclet_app": main_for_host! }
	hosted { "roclet_run": Server.run! }
	targets: {
		inputs_dir: "targets/",
		x64musl: { inputs: ["libhost.a", app] },
		arm64musl: { inputs: ["libhost.a", app] },
		x64mac: { inputs: ["libhost.a", app] },
		arm64mac: { inputs: ["libhost.a", app] },
		x64win: { inputs: ["host.lib", app, "ntdll.lib", "kernel32.lib", "crypt32.lib"] },
	}

import Server

main_for_host! : () => I32
main_for_host! = || main!()
