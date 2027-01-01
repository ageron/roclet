app [main!] {
	cli: platform "https://github.com/roc-lang/basic-cli/releases/download/0.28.1/7brgwR8YUqfeGrkdfF1V4GPPN7DnP7ftqub9KcrTEZtr.tar.zst",
	pf: "./platform/main.roc",
	html: "https://github.com/lukewilliamboswell/joy-html/releases/download/0.19.0-rc.3/pecL4axLGH6BzfhWACbGWzU1bg8CtKpXWqMrG5KijLh.tar.zst",
}

import cli.Stdout
import html.Html
import Home
import Install

main! = |_| {
	home = Html.render(Home.view(Home.initial))
	install = Html.render(Install.view(Install.initial))
	Stdout.line!("${home}<!--ROCLET_PRERENDER_SPLIT-->${install}")
}
