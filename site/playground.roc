app [Model, Msg, init, update, view, subscriptions] {
	pf: platform "https://github.com/lukewilliamboswell/joy/releases/download/0.36.0-rc.1/7tDjamkWbTHozDiMYiQKWegHPAr4qZhYxNfuVZnFwKi9.tar.zst",
	html: "https://github.com/lukewilliamboswell/joy-html/releases/download/0.19.0-rc.1/2w5J5zFS5gXw4qomjVkW8fb89HFgDXvFhh8yxEucYzzR.tar.zst",
}

import Formats

Model : Formats.Model
Msg : Formats.Msg
init = Formats.init
update = Formats.update
view = Formats.view
subscriptions = Formats.subscriptions
