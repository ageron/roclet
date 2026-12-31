app [Model, Msg, init, update, view, subscriptions] {
	pf: platform "https://github.com/lukewilliamboswell/joy/releases/download/0.36.0-rc.1/7tDjamkWbTHozDiMYiQKWegHPAr4qZhYxNfuVZnFwKi9.tar.zst",
	html: "https://github.com/lukewilliamboswell/joy-html/releases/download/0.19.0-rc.1/2w5J5zFS5gXw4qomjVkW8fb89HFgDXvFhh8yxEucYzzR.tar.zst",
}

import Studio

Model : Studio.Model
Msg : Studio.Msg
init = Studio.init
update = Studio.update
view = Studio.view
subscriptions = Studio.subscriptions
