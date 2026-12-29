# Examples

Two small pages with one bug each. Neither bug throws an error, so your error tracker would stay quiet.

```bash
git clone --depth 1 https://github.com/genclass-dev/GenClass.git
cd GenClass
node examples/serve.mjs
```

Open http://localhost:4321. You need Node 20 or newer, and there's nothing to install. The pages load GenClass from jsDelivr, so you
have to be online.

| Page | The bug | Without GenClass | With GenClass |
|---|---|---|---|
| [charged-twice](charged-twice/index.html) | The Pay button stays on while the payment runs | A double-click charges the customer twice | `guard` ignores the second press, so it's one charge |
| [gave-up](gave-up/index.html) | One 503 from the server, after two seconds, and the page gives up | "Sorry, something went wrong." | `heal` asks again 0.2 seconds later, and the menu shows up |

In the console, GenClass says what it did and why:

```
[GenClass] Ignored a duplicate press: The press of button "Pay $24" 119 ms before sent POST /api/pay (#3), still on its way.
Did not pass on the second press of button "Pay $24" 119 ms after the first. (duplicate, 1.00; skip 0.57)
```

Without `?genclass=guard` in the address the pages only report, which is what GenClass does in your app until you turn fixing on.

GenClass has to load before it can help. On someone's very first visit it can miss a request that fails in the first second or so,
which is why the server here takes two seconds to fail.

These are the bugs GenClass handles well. How often it gets things right on apps it has never seen, and what it misses, is in
[RESULTS.md](../docs/runtime/RESULTS.md). The lasting fix is still in the code: turn the button off while the payment runs, and
give the payment an idempotency key.

[check.mjs](check.mjs) opens both pages in a real browser, as a first visit on a 4G line, and checks what this page says. It runs on GitHub when anything here changes.
