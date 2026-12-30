// The money rules of `genclass cyber` (src/cyber/money.mjs): each hole in the ways people write it, and next to it the
// same code done right, which must stay quiet.
import { describe, expect, it } from "vitest";
import * as money from "../src/cyber/money.mjs";
import { named, repoOf } from "./cyber-repo.js";

type Files = Record<string, string>;
const rules = (files: Files) => Object.keys(named(money, files)).filter((id) => named(money, files)[id].length);

/** Each case: what it is, the files with the hole, the files without. */
function twins(rule: string, cases: [string, Files, Files][]) {
  describe(rule, () => {
    it.each(cases)("%s", (_, hole, safe) => {
      expect(rules(hole)).toContain(rule);
      expect(rules(safe)).toEqual([]);
    });
  });
}

const EXPRESS_PAY = (body: string) => `import Stripe from "stripe";
const stripe = new Stripe(process.env.STRIPE_SECRET_KEY);
app.post("/api/pay", requireAuth, async (req, res) => {
${body}
});
`;
const NEXT_PAY = (body: string) => `import { stripe } from "@/lib/stripe";
export async function POST(request: Request) {
${body}
}
`;

twins("amount-visitor", [
  ["a Next.js route behind a schema", {
    "app/api/checkout/route.ts": NEXT_PAY(`  const parsed = schema.safeParse(await request.json());
  if (!parsed.success) return Response.json({ error: "bad" }, { status: 400 });
  const { invoiceId, amountCents } = parsed.data;
  const invoice = await db.invoice.findUnique({ where: { id: invoiceId } });
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: amountCents, product_data: { name: invoice.number } } }],
  });
  return Response.json({ url: session.url });`),
  }, {
    "app/api/checkout/route.ts": NEXT_PAY(`  const { invoiceId } = schema.parse(await request.json());
  const invoice = await db.invoice.findUnique({ where: { id: invoiceId } });
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: invoice.totalCents, product_data: { name: invoice.number } } }],
  });
  return Response.json({ url: session.url });`),
  }],
  ["an Express payment intent", {
    "src/routes/pay.js": EXPRESS_PAY(`  const { amount, invoiceId } = req.body;
  const intent = await stripe.paymentIntents.create({ amount: Math.round(Number(amount) * 100), currency: "eur", metadata: { invoiceId } });
  res.json({ clientSecret: intent.client_secret });`),
  }, {
    "src/routes/pay.js": EXPRESS_PAY(`  const { amount, invoiceId } = req.body;
  const invoice = await Invoice.findById(invoiceId);
  if (amount !== invoice.total) return res.status(400).end();
  const intent = await stripe.paymentIntents.create({ amount: Math.round(Number(amount) * 100), currency: "eur", metadata: { invoiceId } });
  res.json({ clientSecret: intent.client_secret });`),
  }],
  ["a service of the app's own that asks for the payment", {
    "src/routes/pay.js": `import { createPayment } from "../services/payments.js";
router.post("/invoices/:id/pay", requireAuth, async (req, res) => {
  const payment = await createPayment(req.user, req.body.amount);
  res.json(payment);
});
`,
    "src/services/payments.js": `import Stripe from "stripe";
export async function createPayment(user, amount) {
  return stripe.paymentIntents.create({ amount, currency: "usd", customer: user.customerId });
}
`,
  }, {
    "src/routes/pay.js": `import { createPayment } from "../services/payments.js";
router.post("/invoices/:id/pay", requireAuth, async (req, res) => {
  const invoice = await invoices.byId(req.params.id);
  const payment = await createPayment(req.user, invoice.amount);
  res.json(payment);
});
`,
    "src/services/payments.js": `import Stripe from "stripe";
export async function createPayment(user, amount) {
  return stripe.paymentIntents.create({ amount, currency: "usd", customer: user.customerId });
}
`,
  }],
  ["Flask", {
    "app/pay.py": `import stripe
from flask import request

@bp.route("/pay/<int:order_id>", methods=["POST"])
@login_required
def pay(order_id):
    order = Order.query.get_or_404(order_id)
    amount = int(float(request.form["amount"]) * 100)
    intent = stripe.PaymentIntent.create(amount=amount, currency="usd", metadata={"order": order.id})
    return jsonify(client_secret=intent.client_secret)
`,
  }, {
    "app/pay.py": `import stripe
from flask import request

@bp.route("/pay/<int:order_id>", methods=["POST"])
@login_required
def pay(order_id):
    order = Order.query.get_or_404(order_id)
    amount = order.total_cents
    intent = stripe.PaymentIntent.create(amount=amount, currency="usd", metadata={"order": order.id})
    return jsonify(client_secret=intent.client_secret)
`,
  }],
  ["FastAPI with a model", {
    "app/main.py": `import stripe
from fastapi import FastAPI

@app.post("/checkout")
async def checkout(body: CheckoutRequest, user: User = Depends(current_user)):
    session = stripe.checkout.Session.create(
        mode="payment",
        line_items=[{"price_data": {"currency": "usd", "unit_amount": body.price_cents, "product_data": {"name": body.name}}, "quantity": 1}],
    )
    return {"url": session.url}
`,
  }, {
    "app/main.py": `import stripe
from fastapi import FastAPI

PRICES = {"basic": 900, "pro": 2900}

@app.post("/checkout")
async def checkout(body: CheckoutRequest, user: User = Depends(current_user)):
    session = stripe.checkout.Session.create(
        mode="payment",
        line_items=[{"price_data": {"currency": "usd", "unit_amount": PRICES[body.plan], "product_data": {"name": body.plan}}, "quantity": 1}],
    )
    return {"url": session.url}
`,
  }],
  ["a list the browser priced, in Django", {
    "shop/views.py": `import json, stripe

def create_checkout(request):
    data = json.loads(request.body)
    total = 0
    for item in data["items"]:
        total += item["price"] * item["quantity"]
    intent = stripe.PaymentIntent.create(amount=int(total * 100), currency="usd")
    return JsonResponse({"secret": intent.client_secret})
`,
  }, {
    "shop/views.py": `import json, stripe

def create_checkout(request):
    data = json.loads(request.body)
    total = 0
    for item in data["items"]:
        product = Product.objects.get(pk=item["id"])
        total += product.price * item["quantity"]
    intent = stripe.PaymentIntent.create(amount=int(total * 100), currency="usd")
    return JsonResponse({"secret": intent.client_secret})
`,
  }],
  ["Laravel, saved and then paid", {
    "app/Http/Controllers/OrderController.php": `<?php
class OrderController extends Controller
{
    public function store(Request $request)
    {
        $data = $request->validate(['product_id' => 'required', 'total' => 'required|numeric']);
        $order = Order::create(['user_id' => $request->user()->id, 'product_id' => $data['product_id'], 'total' => $data['total']]);
        return redirect($this->checkout->start($order)->url);
    }
}
`,
  }, {
    "app/Http/Controllers/OrderController.php": `<?php
class OrderController extends Controller
{
    public function store(Request $request)
    {
        $data = $request->validate(['product_id' => 'required']);
        $product = Product::findOrFail($data['product_id']);
        $order = Order::create(['user_id' => $request->user()->id, 'product_id' => $product->id, 'total' => $product->price]);
        return redirect($this->checkout->start($order)->url);
    }
}
`,
  }],
  ["plain PHP", {
    "public/charge.php": `<?php
require 'vendor/autoload.php';
\\Stripe\\Stripe::setApiKey(getenv('STRIPE_SECRET_KEY'));
function charge() {
    $amount = $_POST['amount'];
    $intent = \\Stripe\\PaymentIntent::create(['amount' => $amount * 100, 'currency' => 'usd']);
    echo json_encode(['secret' => $intent->client_secret]);
}
charge();
`,
  }, {
    "public/charge.php": `<?php
require 'vendor/autoload.php';
\\Stripe\\Stripe::setApiKey(getenv('STRIPE_SECRET_KEY'));
function charge() {
    $prices = ['basic' => 900, 'pro' => 2900];
    $amount = $prices[$_POST['plan']];
    $intent = \\Stripe\\PaymentIntent::create(['amount' => $amount, 'currency' => 'usd']);
    echo json_encode(['secret' => $intent->client_secret]);
}
charge();
`,
  }],
  ["Rails", {
    "app/controllers/payments_controller.rb": `class PaymentsController < ApplicationController
  def create
    intent = Stripe::PaymentIntent.create(
      amount: (params[:amount].to_f * 100).to_i,
      currency: "usd",
      customer: current_user.stripe_customer_id
    )
    render json: { client_secret: intent.client_secret }
  end
end
`,
  }, {
    "app/controllers/payments_controller.rb": `class PaymentsController < ApplicationController
  def create
    booking = current_user.bookings.find(params[:booking_id])
    intent = Stripe::PaymentIntent.create(
      amount: booking.total_cents,
      currency: "usd",
      customer: current_user.stripe_customer_id
    )
    render json: { client_secret: intent.client_secret }
  end
end
`,
  }],
  ["Go", {
    "internal/api/pay.go": `package api

import "github.com/stripe/stripe-go/v82"

type payRequest struct {
	OrderID string \`json:"order_id"\`
	Amount  int64  \`json:"amount"\`
}

func (s *Server) Pay(w http.ResponseWriter, r *http.Request) {
	var req payRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "bad", 400)
		return
	}
	params := &stripe.PaymentIntentParams{
		Amount:   stripe.Int64(req.Amount),
		Currency: stripe.String("usd"),
	}
	pi, _ := paymentintent.New(params)
	json.NewEncoder(w).Encode(pi.ClientSecret)
}
`,
  }, {
    "internal/api/pay.go": `package api

import "github.com/stripe/stripe-go/v82"

type payRequest struct {
	OrderID string \`json:"order_id"\`
}

func (s *Server) Pay(w http.ResponseWriter, r *http.Request) {
	var req payRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "bad", 400)
		return
	}
	order, err := s.Orders.ByID(r.Context(), req.OrderID)
	params := &stripe.PaymentIntentParams{
		Amount:   stripe.Int64(order.Amount),
		Currency: stripe.String("usd"),
	}
	pi, _ := paymentintent.New(params)
	json.NewEncoder(w).Encode(pi.ClientSecret)
}
`,
  }],
  ["Spring", {
    "src/main/java/shop/PaymentController.java": `package shop;

import com.stripe.model.PaymentIntent;
import com.stripe.param.PaymentIntentCreateParams;

@RestController
public class PaymentController {
    @PostMapping("/api/payments")
    public Map<String, String> create(@RequestBody PaymentRequest request) throws StripeException {
        PaymentIntentCreateParams params = PaymentIntentCreateParams.builder()
            .setAmount(request.getAmount() * 100)
            .setCurrency("usd")
            .build();
        return Map.of("secret", PaymentIntent.create(params).getClientSecret());
    }
}
`,
  }, {
    "src/main/java/shop/PaymentController.java": `package shop;

import com.stripe.model.PaymentIntent;
import com.stripe.param.PaymentIntentCreateParams;

@RestController
public class PaymentController {
    @PostMapping("/api/payments")
    public Map<String, String> create(@RequestBody PaymentRequest request) throws StripeException {
        Order order = orders.findById(request.getOrderId()).orElseThrow();
        PaymentIntentCreateParams params = PaymentIntentCreateParams.builder()
            .setAmount(order.getTotalCents())
            .setCurrency("usd")
            .build();
        return Map.of("secret", PaymentIntent.create(params).getClientSecret());
    }
}
`,
  }],
]);

twins("amount-saved-visitor", [
  ["SQL in Express", {
    "src/routes/orders.js": `router.post("/orders", requireAuth, async (req, res) => {
  const { items, total } = req.body;
  const { rows } = await pool.query("INSERT INTO orders (user_id, items, total) VALUES ($1, $2, $3) RETURNING id", [req.user.id, JSON.stringify(items), total]);
  res.status(201).json(rows[0]);
});
`,
  }, {
    "src/routes/orders.js": `router.post("/orders", requireAuth, async (req, res) => {
  const { items } = req.body;
  const total = await priceOf(items);
  const { rows } = await pool.query("INSERT INTO orders (user_id, items, total) VALUES ($1, $2, $3) RETURNING id", [req.user.id, JSON.stringify(items), total]);
  res.status(201).json(rows[0]);
});
`,
  }],
  ["Django", {
    "shop/views.py": `@login_required
def place(request):
    order = Order.objects.create(user=request.user, address=request.POST["address"], total=request.POST.get("total"))
    return redirect("done", order.id)
`,
  }, {
    "shop/views.py": `@login_required
def place(request):
    cart = Cart.objects.get(user=request.user)
    order = Order.objects.create(user=request.user, address=request.POST["address"], total=cart.total())
    return redirect("done", order.id)
`,
  }],
  ["Spring, field by field", {
    "src/main/java/shop/OrderController.java": `@RestController
public class OrderController {
    @PostMapping("/orders")
    public Order create(@RequestBody OrderRequest request, Principal principal) {
        Order order = new Order();
        order.setOwner(principal.getName());
        order.setTotal(request.getTotal());
        return orders.save(order);
    }
}
`,
  }, {
    "src/main/java/shop/OrderController.java": `@RestController
public class OrderController {
    @PostMapping("/orders")
    public Order create(@RequestBody OrderRequest request, Principal principal) {
        Order order = new Order();
        order.setOwner(principal.getName());
        order.setTotal(prices.totalOf(request.getItems()));
        return orders.save(order);
    }
}
`,
  }],
]);

describe("an amount the payer or the staff may choose", () => {
  it.each([
    ["a donation", { "app/give.py": `import stripe
def donate(request):
    amount = int(request.POST["amount"])
    return stripe.PaymentIntent.create(amount=amount, currency="usd", description="Donation")
` }],
    ["a wallet top-up", { "app/controllers/wallets_controller.rb": `class WalletsController < ApplicationController
  def top_up
    Stripe::PaymentIntent.create(amount: params[:amount].to_i, currency: "usd")
  end
end
` }],
    ["the desk", { "app/Http/Controllers/Admin/OrderController.php": `<?php
class OrderController { public function store(Request $request) { Order::create(['total' => $request->total]); } }
` }],
  ])("%s", (_, files) => expect(rules(files as Files)).toEqual([]));
});

twins("payment-event-unsigned", [
  ["Express", {
    "src/routes/webhooks.js": `router.post("/stripe", express.json(), async (req, res) => {
  const event = req.body;
  if (event.type === "checkout.session.completed") {
    await Order.updateOne({ _id: event.data.object.metadata.orderId }, { status: "paid" });
  }
  res.json({ received: true });
});
`,
  }, {
    "src/routes/webhooks.js": `router.post("/stripe", express.raw({ type: "application/json" }), async (req, res) => {
  const event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.STRIPE_WEBHOOK_SECRET);
  if (event.type === "checkout.session.completed") {
    await Order.updateOne({ _id: event.data.object.metadata.orderId }, { status: "paid" });
  }
  res.json({ received: true });
});
`,
  }],
  ["a service that acts on the event, checked in front of the route", {
    "src/hooks.js": `import { onEvent } from "./billing.js";
export async function receive(req, res) {
  await onEvent(req.body);
  res.sendStatus(200);
}
app.post("/webhooks/stripe", receive);
`,
    "src/billing.js": `export async function onEvent(event) {
  switch (event.type) {
    case "invoice.paid":
      await db.query("UPDATE accounts SET plan = 'pro' WHERE customer = $1", [event.data.object.customer]);
  }
}
`,
  }, {
    "src/hooks.js": `import { onEvent } from "./billing.js";
import { fromStripe } from "./gate.js";
export async function receive(req, res) {
  await onEvent(req.body);
  res.sendStatus(200);
}
app.post("/webhooks/stripe", fromStripe, receive);
`,
    "src/gate.js": `export function fromStripe(req, res, next) {
  req.body = stripe.webhooks.constructEvent(req.rawBody, req.get("stripe-signature"), process.env.WHSEC);
  next();
}
`,
    "src/billing.js": `export async function onEvent(event) {
  switch (event.type) {
    case "invoice.paid":
      await db.query("UPDATE accounts SET plan = 'pro' WHERE customer = $1", [event.data.object.customer]);
  }
}
`,
  }],
  ["Flask", {
    "app/hooks.py": `@app.route("/webhook", methods=["POST"])
def webhook():
    event = request.get_json()
    if event["type"] == "payment_intent.succeeded":
        order = Order.query.get(event["data"]["object"]["metadata"]["order_id"])
        order.status = "paid"
        db.session.commit()
    return "", 200
`,
  }, {
    "app/hooks.py": `@app.route("/webhook", methods=["POST"])
def webhook():
    event = stripe.Webhook.construct_event(request.data, request.headers["Stripe-Signature"], endpoint_secret)
    if event["type"] == "payment_intent.succeeded":
        order = Order.query.get(event["data"]["object"]["metadata"]["order_id"])
        order.status = "paid"
        db.session.commit()
    return "", 200
`,
  }],
  ["FastAPI, asked again from the service", {
    "app/hooks.py": `@router.post("/hooks/stripe")
async def stripe_hook(request: Request, db: Session = Depends(get_db)):
    payload = await request.json()
    if payload["type"] == "checkout.session.completed":
        db.query(Order).filter(Order.id == payload["data"]["object"]["client_reference_id"]).update({"paid": True})
        db.commit()
    return {"ok": True}
`,
  }, {
    "app/hooks.py": `@router.post("/hooks/stripe")
async def stripe_hook(request: Request, db: Session = Depends(get_db)):
    payload = await request.json()
    event = stripe.Event.retrieve(payload["id"])
    if event["type"] == "checkout.session.completed":
        db.query(Order).filter(Order.id == event["data"]["object"]["client_reference_id"]).update({"paid": True})
        db.commit()
    return {"ok": True}
`,
  }],
  ["Laravel", {
    "app/Http/Controllers/StripeWebhookController.php": `<?php
class StripeWebhookController extends Controller
{
    public function handle(Request $request)
    {
        $payload = json_decode($request->getContent(), true);
        if ($payload['type'] === 'checkout.session.completed') {
            Order::where('session_id', $payload['data']['object']['id'])->update(['status' => 'paid']);
        }
        return response()->noContent();
    }
}
`,
  }, {
    "app/Http/Controllers/StripeWebhookController.php": `<?php
class StripeWebhookController extends CashierController
{
    public function handle(Request $request)
    {
        $payload = json_decode($request->getContent(), true);
        if ($payload['type'] === 'checkout.session.completed') {
            Order::where('session_id', $payload['data']['object']['id'])->update(['status' => 'paid']);
        }
        return response()->noContent();
    }
}
`,
  }],
  ["a PHP script of its own", {
    "public/webhook.php": `<?php
require __DIR__ . '/../db.php';
$event = json_decode(file_get_contents('php://input'));
switch ($event->type) {
    case 'payment_intent.succeeded':
        $pdo->prepare('UPDATE orders SET paid = 1 WHERE intent = ?')->execute([$event->data->object->id]);
        break;
}
http_response_code(200);
`,
  }, {
    "public/webhook.php": `<?php
require __DIR__ . '/../db.php';
$event = \\Stripe\\Webhook::constructEvent(file_get_contents('php://input'), $_SERVER['HTTP_STRIPE_SIGNATURE'], getenv('STRIPE_WEBHOOK_SECRET'));
switch ($event->type) {
    case 'payment_intent.succeeded':
        $pdo->prepare('UPDATE orders SET paid = 1 WHERE intent = ?')->execute([$event->data->object->id]);
        break;
}
http_response_code(200);
`,
  }],
  ["Rails", {
    "app/controllers/webhooks_controller.rb": `class WebhooksController < ApplicationController
  skip_before_action :verify_authenticity_token

  def stripe
    event = JSON.parse(request.body.read)
    case event["type"]
    when "invoice.payment_succeeded"
      Account.find_by(customer: event["data"]["object"]["customer"]).update!(plan: "pro")
    end
    head :ok
  end
end
`,
  }, {
    "app/controllers/webhooks_controller.rb": `class WebhooksController < ApplicationController
  skip_before_action :verify_authenticity_token

  def stripe
    event = Stripe::Webhook.construct_event(request.body.read, request.env["HTTP_STRIPE_SIGNATURE"], ENV.fetch("STRIPE_WEBHOOK_SECRET"))
    case event["type"]
    when "invoice.payment_succeeded"
      Account.find_by(customer: event["data"]["object"]["customer"]).update!(plan: "pro")
    end
    head :ok
  end
end
`,
  }],
  ["gin", {
    "internal/hooks.go": `package hooks

func (h *Handler) Stripe(c *gin.Context) {
	var event stripe.Event
	if err := c.ShouldBindJSON(&event); err != nil {
		c.Status(400)
		return
	}
	switch event.Type {
	case "checkout.session.completed":
		h.db.Exec("UPDATE orders SET paid = true WHERE session = $1", event.ID)
	}
	c.Status(200)
}
`,
  }, {
    "internal/hooks.go": `package hooks

func (h *Handler) Stripe(c *gin.Context) {
	payload, _ := io.ReadAll(c.Request.Body)
	event, err := webhook.ConstructEvent(payload, c.GetHeader("Stripe-Signature"), h.whsec)
	if err != nil {
		c.Status(400)
		return
	}
	switch event.Type {
	case "checkout.session.completed":
		h.db.Exec("UPDATE orders SET paid = true WHERE session = $1", event.ID)
	}
	c.Status(200)
}
`,
  }],
  ["Spring", {
    "src/main/java/shop/StripeHook.java": `@RestController
public class StripeHook {
    @PostMapping("/webhooks/stripe")
    public ResponseEntity<Void> receive(@RequestBody String payload) {
        JsonNode event = mapper.readTree(payload);
        if ("checkout.session.completed".equals(event.path("type").asText())) {
            orderService.save(event.path("data").path("object").path("id").asText());
        }
        return ResponseEntity.ok().build();
    }
}
`,
  }, {
    "src/main/java/shop/StripeHook.java": `@RestController
public class StripeHook {
    @PostMapping("/webhooks/stripe")
    public ResponseEntity<Void> receive(@RequestBody String payload, @RequestHeader("Stripe-Signature") String sig) {
        Event event = Webhook.constructEvent(payload, sig, endpointKey);
        if ("checkout.session.completed".equals(event.getType())) {
            orderService.save(event.getId());
        }
        return ResponseEntity.ok().build();
    }
}
`,
  }],
]);

twins("partner-event-unsigned", [
  ["a delivery service, Django", {
    "shipping/views.py": `@csrf_exempt
def courier_webhook(request):
    data = json.loads(request.body)
    Parcel.objects.filter(tracking=data["tracking"]).update(status=data["status"])
    return HttpResponse(status=204)
`,
  }, {
    "shipping/views.py": `@csrf_exempt
def courier_webhook(request):
    mac = hmac.new(settings.COURIER_KEY, request.body, "sha256").hexdigest()
    if not hmac.compare_digest(mac, request.headers.get("X-Courier-Mac", "")):
        return HttpResponse(status=401)
    data = json.loads(request.body)
    Parcel.objects.filter(tracking=data["tracking"]).update(status=data["status"])
    return HttpResponse(status=204)
`,
  }],
  ["Express, with a word in the address", {
    "src/hooks.js": `app.post("/webhooks/courier", async (req, res) => {
  await db.query("UPDATE parcels SET status = $1 WHERE tracking = $2", [req.body.status, req.body.tracking]);
  res.sendStatus(204);
});
`,
  }, {
    "src/hooks.js": `app.post("/webhooks/courier/:key", async (req, res) => {
  if (req.params.key !== process.env.COURIER_SECRET) return res.sendStatus(401);
  await db.query("UPDATE parcels SET status = $1 WHERE tracking = $2", [req.body.status, req.body.tracking]);
  res.sendStatus(204);
});
`,
  }],
]);

twins("signature-optional", [
  ["Express", {
    "src/hooks.js": `app.post("/webhooks/courier", async (req, res) => {
  const signature = req.headers["x-courier-signature"];
  if (signature && signature !== sign(req.rawBody)) {
    return res.status(401).end();
  }
  await db.query("UPDATE parcels SET status = $1 WHERE tracking = $2", [req.body.status, req.body.tracking]);
  res.sendStatus(204);
});
`,
  }, {
    "src/hooks.js": `app.post("/webhooks/courier", async (req, res) => {
  const signature = req.headers["x-courier-signature"];
  if (!signature || signature !== sign(req.rawBody)) {
    return res.status(401).end();
  }
  await db.query("UPDATE parcels SET status = $1 WHERE tracking = $2", [req.body.status, req.body.tracking]);
  res.sendStatus(204);
});
`,
  }],
  ["a check in a block of its own, Python", {
    "app/hooks.py": `@app.post("/webhooks/courier")
async def courier(request: Request):
    raw = await request.body()
    signature = request.headers.get("X-Signature")
    if signature:
        mac = hmac.new(KEY, raw, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(mac, signature):
            raise HTTPException(status_code=401)
    data = json.loads(raw)
    db.execute("UPDATE parcels SET status = ? WHERE id = ?", (data["status"], data["id"]))
    return {"ok": True}
`,
  }, {
    "app/hooks.py": `@app.post("/webhooks/courier")
async def courier(request: Request):
    raw = await request.body()
    signature = request.headers.get("X-Signature")
    if signature:
        mac = hmac.new(KEY, raw, hashlib.sha256).hexdigest()
        if not hmac.compare_digest(mac, signature):
            raise HTTPException(status_code=401)
    else:
        raise HTTPException(status_code=401)
    data = json.loads(raw)
    db.execute("UPDATE parcels SET status = ? WHERE id = ?", (data["status"], data["id"]))
    return {"ok": True}
`,
  }],
  ["PHP", {
    "public/hook.php": `<?php
function receive() {
    $sig = $_SERVER['HTTP_X_SIGNATURE'] ?? null;
    $body = file_get_contents('php://input');
    if ($sig !== null && !hash_equals(hash_hmac('sha256', $body, getenv('KEY')), $sig)) {
        http_response_code(401);
        exit;
    }
    db()->prepare('UPDATE parcels SET status = ?')->execute([json_decode($body)->status]);
}
receive();
`,
  }, {
    "public/hook.php": `<?php
function receive() {
    $sig = $_SERVER['HTTP_X_SIGNATURE'] ?? '';
    $body = file_get_contents('php://input');
    if (!hash_equals(hash_hmac('sha256', $body, getenv('KEY')), $sig)) {
        http_response_code(401);
        exit;
    }
    db()->prepare('UPDATE parcels SET status = ?')->execute([json_decode($body)->status]);
}
receive();
`,
  }],
  ["Go", {
    "hooks.go": `package main

func courier(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	sig := r.Header.Get("X-Signature")
	if sig != "" && !validMAC(body, sig) {
		http.Error(w, "bad signature", http.StatusUnauthorized)
		return
	}
	db.Exec("UPDATE parcels SET status = 'done' WHERE id = $1", string(body))
}
`,
  }, {
    "hooks.go": `package main

func courier(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	sig := r.Header.Get("X-Signature")
	if sig == "" || !validMAC(body, sig) {
		http.Error(w, "bad signature", http.StatusUnauthorized)
		return
	}
	db.Exec("UPDATE parcels SET status = 'done' WHERE id = $1", string(body))
}
`,
  }],
  ["Rails", {
    "app/controllers/hooks_controller.rb": `class HooksController < ApplicationController
  def courier
    signature = request.headers["X-Signature"]
    if signature.present? && !valid_signature?(signature)
      return head :unauthorized
    end
    Parcel.find_by(tracking: params[:tracking]).update!(status: params[:status])
    head :ok
  end
end
`,
  }, {
    "app/controllers/hooks_controller.rb": `class HooksController < ApplicationController
  def courier
    signature = request.headers["X-Signature"]
    return head :unauthorized if signature.blank? || !valid_signature?(signature)
    Parcel.find_by(tracking: params[:tracking]).update!(status: params[:status])
    head :ok
  end
end
`,
  }],
]);

it("work that is done only when the signature is there and right is not named", () => {
  expect(rules({
    "src/hooks.js": `app.post("/webhooks/courier", async (req, res) => {
  const signature = req.headers["x-courier-signature"];
  if (signature && matches(signature, req.rawBody)) {
    await db.query("UPDATE parcels SET status = $1", [req.body.status]);
    return res.sendStatus(204);
  }
  res.status(401).end();
});
`,
  })).toEqual([]);
});

twins("balance-race", [
  ["mongoose", {
    "src/routes/redeem.js": `router.post("/redeem", requireAuth, async (req, res) => {
  const card = await GiftCard.findOne({ code: req.body.code });
  if (!card || card.balance < req.body.amount) return res.status(400).json({ error: "Not enough" });
  card.balance -= req.body.amount;
  await card.save();
  res.json({ left: card.balance });
});
`,
  }, {
    "src/routes/redeem.js": `router.post("/redeem", requireAuth, async (req, res) => {
  const card = await GiftCard.findOneAndUpdate({ code: req.body.code, balance: { $gte: req.body.amount } }, { $inc: { balance: -req.body.amount } }, { new: true });
  if (!card) return res.status(400).json({ error: "Not enough" });
  res.json({ left: card.balance });
});
`,
  }],
  ["Prisma, one credit for one picture", {
    "app/api/generate/route.ts": `export async function POST(req: Request) {
  const session = await auth();
  const user = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (user.credits <= 0) return new Response("No credits", { status: 402 });
  const image = await generate(await req.json());
  await prisma.user.update({ where: { id: user.id }, data: { credits: user.credits - 1 } });
  return Response.json(image);
}
`,
  }, {
    "app/api/generate/route.ts": `export async function POST(req: Request) {
  const session = await auth();
  const taken = await prisma.user.updateMany({ where: { id: session.user.id, credits: { gte: 1 } }, data: { credits: { decrement: 1 } } });
  if (taken.count === 0) return new Response("No credits", { status: 402 });
  return Response.json(await generate(await req.json()));
}
`,
  }],
  ["SQL in Python", {
    "app/cards.py": `def redeem(code, amount):
    cur.execute("SELECT id, balance FROM gift_cards WHERE code = %s", (code,))
    card = cur.fetchone()
    if card["balance"] < amount:
        raise ValueError("not enough")
    left = card["balance"] - amount
    cur.execute("UPDATE gift_cards SET balance = %s WHERE id = %s", (left, card["id"]))
    conn.commit()
`,
  }, {
    "app/cards.py": `def redeem(code, amount):
    cur.execute("SELECT id, balance FROM gift_cards WHERE code = %s FOR UPDATE", (code,))
    card = cur.fetchone()
    if card["balance"] < amount:
        raise ValueError("not enough")
    left = card["balance"] - amount
    cur.execute("UPDATE gift_cards SET balance = %s WHERE id = %s", (left, card["id"]))
    conn.commit()
`,
  }],
  ["Django", {
    "wallet/services.py": `def spend(user, amount):
    wallet = Wallet.objects.get(user=user)
    if wallet.balance < amount:
        raise NotEnough()
    wallet.balance = wallet.balance - amount
    wallet.save()
`,
  }, {
    "wallet/services.py": `def spend(user, amount):
    with transaction.atomic():
        wallet = Wallet.objects.select_for_update().get(user=user)
        if wallet.balance < amount:
            raise NotEnough()
        wallet.balance = wallet.balance - amount
        wallet.save()
`,
  }],
  ["Eloquent", {
    "app/Services/Orders.php": `<?php
class Orders {
    public function place(Product $product, int $n) {
        if ($product->stock < $n) {
            throw new OutOfStock();
        }
        $product->stock = $product->stock - $n;
        $product->save();
    }
}
`,
  }, {
    "app/Services/Orders.php": `<?php
class Orders {
    public function place(int $id, int $n) {
        DB::transaction(function () use ($id, $n) {
            $product = Product::whereKey($id)->lockForUpdate()->first();
            if ($product->stock < $n) {
                throw new OutOfStock();
            }
            $product->stock = $product->stock - $n;
            $product->save();
        });
    }
}
`,
  }],
  ["Spring Data", {
    "src/main/java/bank/WalletService.java": `@Service
public class WalletService {
    @Transactional
    public void pay(Long id, BigDecimal amount) {
        Wallet wallet = wallets.findById(id).orElseThrow();
        if (wallet.getBalance().compareTo(amount) < 0) {
            throw new NotEnoughException();
        }
        wallet.setBalance(wallet.getBalance().subtract(amount));
        wallets.save(wallet);
    }
}
`,
  }, {
    "src/main/java/bank/WalletService.java": `@Service
public class WalletService {
    @Transactional
    public void pay(Long id, BigDecimal amount) {
        Wallet wallet = wallets.findByIdForUpdate(id).orElseThrow();
        if (wallet.getBalance().compareTo(amount) < 0) {
            throw new NotEnoughException();
        }
        wallet.setBalance(wallet.getBalance().subtract(amount));
        wallets.save(wallet);
    }
}
`,
  }],
  ["GORM", {
    "internal/wallet.go": `package wallet

func (s *Service) Spend(ctx context.Context, id uint, amount int64) error {
	var w Wallet
	if err := s.db.First(&w, id).Error; err != nil {
		return err
	}
	if w.Balance < amount {
		return ErrNotEnough
	}
	w.Balance -= amount
	return s.db.Save(&w).Error
}
`,
  }, {
    "internal/wallet.go": `package wallet

func (s *Service) Spend(ctx context.Context, id uint, amount int64) error {
	res := s.db.Model(&Wallet{}).Where("id = ? AND balance >= ?", id, amount).Update("balance", gorm.Expr("balance - ?", amount))
	if res.RowsAffected == 0 {
		return ErrNotEnough
	}
	return res.Error
}
`,
  }],
  ["taken off in one step, asked before", {
    "app/Services/Credits.php": `<?php
class Credits {
    public function take(User $user) {
        if ($user->credits < 1) {
            return false;
        }
        $user->decrement('credits');
        return true;
    }
}
`,
  }, {
    "app/Services/Credits.php": `<?php
class Credits {
    public function take(User $user) {
        return User::whereKey($user->id)->where('credits', '>=', 1)->decrement('credits') === 1;
    }
}
`,
  }],
]);

twins("token-from-known", [
  ["the email and the time, PHP", {
    "src/reset.php": `<?php
function requestReset(string $email) {
    $token = sha1($email . time());
    db()->prepare('INSERT INTO password_resets (email, token) VALUES (?, ?)')->execute([$email, $token]);
}
`,
  }, {
    "src/reset.php": `<?php
function requestReset(string $email) {
    $token = bin2hex(random_bytes(32));
    db()->prepare('INSERT INTO password_resets (email, token) VALUES (?, ?)')->execute([$email, hash('sha256', $token)]);
}
`,
  }],
  ["Python", {
    "accounts/reset.py": `def start_reset(user):
    reset_token = hashlib.md5(f"{user.email}{int(time.time())}".encode()).hexdigest()
    ResetToken.objects.create(user=user, token=reset_token)
`,
  }, {
    "accounts/reset.py": `def start_reset(user):
    reset_token = hashlib.md5(f"{user.email}{settings.SECRET_KEY}{user.password}".encode()).hexdigest()
    ResetToken.objects.create(user=user, token=reset_token)
`,
  }],
  ["Node, the number of the account in other letters", {
    "src/routes/invite.js": `router.post("/invites", requireAuth, async (req, res) => {
  const inviteToken = Buffer.from(req.body.email + ":" + Date.now()).toString("base64");
  await db.query("INSERT INTO invites (token) VALUES ($1)", [inviteToken]);
  res.json({ link: "/join/" + inviteToken });
});
`,
  }, {
    "src/routes/invite.js": `router.post("/invites", requireAuth, async (req, res) => {
  const inviteToken = randomBytes(32).toString("base64url");
  await db.query("INSERT INTO invites (token, email) VALUES ($1, $2)", [inviteToken, req.body.email]);
  res.json({ link: "/join/" + inviteToken });
});
`,
  }],
  ["Ruby", {
    "app/models/user.rb": `class User < ApplicationRecord
  def make_reset
    update!(reset_token: Digest::SHA1.hexdigest("#{email}#{Time.now.to_i}"))
  end
end
`,
  }, {
    "app/models/user.rb": `class User < ApplicationRecord
  def make_reset
    update!(reset_token: SecureRandom.urlsafe_base64(32))
  end
end
`,
  }],
  ["Go", {
    "auth/reset.go": `package auth

func resetToken(user User) string {
	sum := md5.Sum([]byte(user.Email + strconv.FormatInt(time.Now().Unix(), 10)))
	token := hex.EncodeToString(sum[:])
	return token
}

func NewSession(user User) string {
	sessionToken := fmt.Sprintf("%x", sha256.Sum256([]byte(user.Email)))
	return sessionToken
}
`,
  }, {
    "auth/reset.go": `package auth

func resetToken(user User) string {
	b := make([]byte, 32)
	rand.Read(b)
	token := hex.EncodeToString(b)
	return token
}
`,
  }],
  ["Java", {
    "src/main/java/app/ResetService.java": `public class ResetService {
    public void start(User user) {
        String token = DigestUtils.md5Hex(user.getEmail() + System.currentTimeMillis());
        user.setResetToken(token);
        users.save(user);
    }
}
`,
  }, {
    "src/main/java/app/ResetService.java": `public class ResetService {
    public void start(User user) {
        String token = UUID.randomUUID().toString();
        user.setResetToken(DigestUtils.sha256Hex(token));
        users.save(user);
    }
}
`,
  }],
]);

it("a hash of something known that protects nothing is not named", () => {
  expect(rules({
    "app/avatar.py": `def avatar(user):
    token = hashlib.md5(user.email.lower().encode()).hexdigest()
    return f"https://www.gravatar.com/avatar/{token}"
`,
    "src/rates.js": `export async function rates(id) {
  const cacheKey = createHash("md5").update(id).digest("hex");
  return cache.get(cacheKey);
}
`,
  })).toEqual([]);
});

twins("code-random-maker", [
  ["a maker of its own", {
    "src/lib/codes.js": `export function generateOtp() {
  let digits = "";
  for (let i = 0; i < 6; i++) digits += Math.floor(Math.random() * 10);
  return digits;
}
`,
  }, {
    "src/lib/codes.js": `export function generateOtp() {
  return String(randomInt(100000, 1000000));
}
export function retryIn(n) {
  return n * 1000 + Math.random() * 200;
}
`,
  }],
  ["a code for signing in", {
    "src/routes/login.js": `router.post("/login/code", async (req, res) => {
  const code = Math.floor(100000 + Math.random() * 900000).toString();
  await sendMail(req.body.email, "Your sign-in code", code);
  res.sendStatus(204);
});
`,
  }, {
    "src/routes/login.js": `router.post("/rooms", async (req, res) => {
  const roomCode = Math.floor(100000 + Math.random() * 900000).toString();
  await rooms.create(roomCode);
  res.json({ roomCode });
});
`,
  }],
]);

twins("setting-spare", [
  ["pydantic", {
    "app/settings.py": `from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    database_url: str = "postgresql://localhost/app"
    session_secret: str = "bright-harbour-seven"
    session_secret_header: str = "X-Session"
`,
  }, {
    "app/settings.py": `from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    database_url: str = "postgresql://localhost/app"
    session_secret: str
    session_cookie: str = "app_session"
`,
  }],
  ["pydantic, refused where it counts", {
    "app/settings.py": `from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    jwt_secret: str = Field(default="bright-harbour-seven")
`,
  }, {
    "app/settings.py": `from pydantic_settings import BaseSettings

class Settings(BaseSettings):
    environment: str = "local"
    jwt_secret: str = Field(default="bright-harbour-seven")

    @model_validator(mode="after")
    def real_secret(self):
        if self.environment != "local" and self.jwt_secret == "bright-harbour-seven":
            raise ValueError("JWT_SECRET is not set")
        return self
`,
  }],
  ["Go with a helper", {
    "internal/config/config.go": `package config

func Load() Config {
	return Config{
		Port:      getenv("PORT", "8080"),
		JWTSecret: getenv("JWT_SECRET", "bright-harbour-seven"),
	}
}
`,
  }, {
    "internal/config/config.go": `package config

func Load() Config {
	return Config{
		Port:      getenv("PORT", "8080"),
		JWTSecret: mustEnv("JWT_SECRET"),
	}
}
`,
  }],
  ["Spring's application.yml", {
    "src/main/resources/application.yml": "server:\n  port: ${PORT:8080}\napp:\n  jwt:\n    secret: ${JWT_SECRET:bright-harbour-seven}\n    issuer: ${JWT_ISSUER:https://shop.test}\n",
  }, {
    "src/main/resources/application.yml": "server:\n  port: ${PORT:8080}\napp:\n  jwt:\n    secret: ${JWT_SECRET}\n    issuer: ${JWT_ISSUER:https://shop.test}\n",
  }],
  ["NestJS", {
    "src/auth/auth.module.ts": `export const jwt = JwtModule.registerAsync({
  useFactory: (config: ConfigService) => ({ secret: config.get<string>("JWT_SECRET") || "bright-harbour-seven" }),
});
`,
  }, {
    "src/auth/auth.module.ts": `export const jwt = JwtModule.registerAsync({
  useFactory: (config: ConfigService) => ({ secret: config.getOrThrow<string>("JWT_SECRET"), signOptions: { expiresIn: config.get("JWT_EXPIRES") || "15m" } }),
});
`,
  }],
  ["Rails", {
    "config/initializers/session.rb": `Rails.application.config.link_secret = ENV.fetch("LINK_SIGNING_KEY") { "bright-harbour-seven" }
`,
  }, {
    "config/initializers/session.rb": `Rails.application.config.link_secret = ENV.fetch("LINK_SIGNING_KEY")
`,
  }],
  ["Laravel", {
    "config/services.php": `<?php
return ['partner' => ['webhook_secret' => env('PARTNER_WEBHOOK_SECRET', 'bright-harbour-seven')]];
`,
  }, {
    "config/services.php": `<?php
return ['partner' => ['webhook_secret' => env('PARTNER_WEBHOOK_SECRET'), 'name' => env('PARTNER_NAME', 'bright-harbour')]];
`,
  }],
  ["Java", {
    "src/main/java/app/Keys.java": `public class Keys {
    static final String SIGNING = System.getenv().getOrDefault("TOKEN_SIGNING_KEY", "bright-harbour-seven");
}
`,
  }, {
    "src/main/java/app/Keys.java": `public class Keys {
    static final String SIGNING = Objects.requireNonNull(System.getenv("TOKEN_SIGNING_KEY"));
}
`,
  }],
]);

twins("balance-race", [
  ["a coupon for one time, Prisma", {
    "app/api/redeem/route.ts": `export async function POST(req: Request) {
  const { code } = await req.json();
  const coupon = await prisma.coupon.findUnique({ where: { code } });
  if (!coupon || coupon.used) return Response.json({ error: "Not valid" }, { status: 400 });
  await grantDiscount(coupon.value);
  await prisma.coupon.update({ where: { id: coupon.id }, data: { used: true } });
  return Response.json({ ok: true });
}
`,
  }, {
    "app/api/redeem/route.ts": `export async function POST(req: Request) {
  const { code } = await req.json();
  const coupon = await prisma.coupon.findUnique({ where: { code } });
  if (!coupon || coupon.used) return Response.json({ error: "Not valid" }, { status: 400 });
  const taken = await prisma.coupon.updateMany({ where: { id: coupon.id, used: false }, data: { used: true } });
  if (taken.count === 1) await grantDiscount(coupon.value);
  return Response.json({ ok: taken.count === 1 });
}
`,
  }],
  ["a code for so many times, Drizzle", {
    "src/routes/promo.ts": `app.post("/promo", async (c) => {
  const [promo] = await db.select().from(promos).where(eq(promos.code, (await c.req.json()).code));
  if (!promo || promo.usedCount >= promo.maxUses) return c.json({ error: "Used up" }, 400);
  await db.update(promos).set({ usedCount: promo.usedCount + 1 }).where(eq(promos.id, promo.id));
  return c.json({ off: promo.percent });
});
`,
  }, {
    "src/routes/promo.ts": `app.post("/promo", async (c) => {
  const [promo] = await db.select().from(promos).where(eq(promos.code, (await c.req.json()).code));
  if (!promo || promo.usedCount >= promo.maxUses) return c.json({ error: "Used up" }, 400);
  const rows = await db.update(promos).set({ usedCount: promo.usedCount + 1 }).where(and(eq(promos.id, promo.id), lt(promos.usedCount, promos.maxUses))).returning();
  return rows.length ? c.json({ off: promo.percent }) : c.json({ error: "Used up" }, 400);
});
`,
  }],
  ["a voucher in Django", {
    "shop/vouchers.py": `def redeem(request, code):
    voucher = Voucher.objects.get(code=code)
    if voucher.redeemed_at:
        return HttpResponseBadRequest("used")
    credit(request.user, voucher.amount)
    voucher.redeemed_at = timezone.now()
    voucher.save()
    return redirect("account")
`,
  }, {
    "shop/vouchers.py": `def redeem(request, code):
    voucher = Voucher.objects.get(code=code)
    taken = Voucher.objects.filter(pk=voucher.pk, redeemed_at=None).update(redeemed_at=timezone.now())
    if taken:
        credit(request.user, voucher.amount)
    return redirect("account")
`,
  }],
  ["a voucher in Laravel", {
    "app/Http/Controllers/VoucherController.php": `<?php
class VoucherController extends Controller
{
    public function redeem(Request $request)
    {
        $voucher = Voucher::where('code', $request->code)->firstOrFail();
        if ($voucher->used_count >= $voucher->max_uses) {
            abort(422);
        }
        $voucher->increment('used_count');
        return back();
    }
}
`,
  }, {
    "app/Http/Controllers/VoucherController.php": `<?php
class VoucherController extends Controller
{
    public function redeem(Request $request)
    {
        $taken = Voucher::where('code', $request->code)->whereColumn('used_count', '<', 'max_uses')->increment('used_count');
        abort_unless($taken, 422);
        return back();
    }
}
`,
  }],
]);

twins("payment-event-unsigned", [
  ["one of two handlers in a file", {
    "app/hooks.py": `@app.post("/hooks/courier")
async def courier(request: Request):
    raw = await request.body()
    verify_courier(raw, request.headers.get("X-Courier-Signature"))
    db.execute("UPDATE parcels SET status = 'done' WHERE id = ?", (json.loads(raw)["id"],))

@app.post("/hooks/stripe")
async def paid(request: Request):
    event = await request.json()
    if event["type"] == "invoice.paid":
        db.execute("UPDATE accounts SET plan = 'pro' WHERE customer = ?", (event["data"]["object"]["customer"],))
`,
  }, {
    "app/hooks.py": `@app.post("/hooks/courier")
async def courier(request: Request):
    raw = await request.body()
    verify_courier(raw, request.headers.get("X-Courier-Signature"))
    db.execute("UPDATE parcels SET status = 'done' WHERE id = ?", (json.loads(raw)["id"],))

@app.post("/hooks/stripe", dependencies=[Depends(from_stripe)])
async def paid(request: Request):
    event = await request.json()
    if event["type"] == "invoice.paid":
        db.execute("UPDATE accounts SET plan = 'pro' WHERE customer = ?", (event["data"]["object"]["customer"],))

def from_stripe(request: Request):
    stripe.WebhookSignature.verify_header(request.state.raw, request.headers["Stripe-Signature"], KEY)
`,
  }],
  ["NestJS", {
    "src/billing/billing.controller.ts": `@Controller("billing")
export class BillingController {
  constructor(private readonly orders: OrdersService) {}

  @Post("webhook")
  async handle(@Body() event: any) {
    if (event.type === "checkout.session.completed") {
      await this.orders.update(event.data.object.metadata.orderId, { status: "paid" });
    }
    return { received: true };
  }
}
`,
  }, {
    "src/billing/billing.controller.ts": `@Controller("billing")
export class BillingController {
  constructor(private readonly orders: OrdersService) {}

  @Post("webhook")
  @UseGuards(StripeSignatureGuard)
  async handle(@Body() event: any) {
    if (event.type === "checkout.session.completed") {
      await this.orders.update(event.data.object.metadata.orderId, { status: "paid" });
    }
    return { received: true };
  }
}
`,
  }],
  ["PayPal in Next.js", {
    "app/api/paypal/route.ts": `export async function POST(req: Request) {
  const body = await req.json();
  if (body.event_type === "PAYMENT.CAPTURE.COMPLETED") {
    await prisma.order.update({ where: { id: body.resource.custom_id }, data: { paid: true } });
  }
  return new Response(null, { status: 204 });
}
`,
  }, {
    "app/api/paypal/route.ts": `export async function POST(req: Request) {
  const body = await req.json();
  if (!(await verifyPayPal(req.headers, body))) return new Response(null, { status: 400 });
  if (body.event_type === "PAYMENT.CAPTURE.COMPLETED") {
    await prisma.order.update({ where: { id: body.resource.custom_id }, data: { paid: true } });
  }
  return new Response(null, { status: 204 });
}
`,
  }],
]);

twins("signature-optional", [
  ["an else that reads the body all the same", {
    "app/api/stripe/route.ts": `export async function POST(req: Request) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");
  let event;
  if (sig) {
    event = stripe.webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET!);
  } else {
    event = JSON.parse(body);
  }
  if (event.type === "invoice.paid") await prisma.account.update({ where: { customer: event.data.object.customer }, data: { plan: "pro" } });
  return Response.json({ received: true });
}
`,
  }, {
    "app/api/stripe/route.ts": `export async function POST(req: Request) {
  const body = await req.text();
  const sig = req.headers.get("stripe-signature");
  let event;
  if (sig) {
    event = stripe.webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET!);
  } else {
    return new Response("No signature", { status: 400 });
  }
  if (event.type === "invoice.paid") await prisma.account.update({ where: { customer: event.data.object.customer }, data: { plan: "pro" } });
  return Response.json({ received: true });
}
`,
  }],
]);

it("a link that is good for one time is not money", () => {
  expect(rules({
    "accounts/reset.py": `def finish(request, token):
    row = ResetToken.objects.get(token=token)
    if row.used:
        return HttpResponseBadRequest()
    row.used = True
    row.save()
`,
  })).toEqual([]);
});

twins("amount-visitor", [
  ["the key is the name", {
    "src/routes/pay.js": EXPRESS_PAY(`  const { invoiceId } = req.body;
  const amount = parseInt(req.body.amount, 10);
  const intent = await stripe.paymentIntents.create({ amount, currency: "eur", metadata: { invoiceId } });
  res.json({ clientSecret: intent.client_secret });`),
  }, {
    "src/routes/pay.js": EXPRESS_PAY(`  const { invoiceId } = req.body;
  const { amount } = await invoices.byId(invoiceId);
  const intent = await stripe.paymentIntents.create({ amount, currency: "eur", metadata: { invoiceId } });
  res.json({ clientSecret: intent.client_secret });`),
  }],
  ["a server action", {
    "app/pay/actions.ts": `"use server";
import { stripe } from "@/lib/stripe";
export async function pay(formData: FormData) {
  const amount = Number(formData.get("amount"));
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: amount * 100, product_data: { name: "Invoice" } } }],
  });
  redirect(session.url!);
}
`,
  }, {
    "app/pay/actions.ts": `"use server";
import { stripe } from "@/lib/stripe";
export async function pay(formData: FormData) {
  const invoice = await db.invoice.findUnique({ where: { id: String(formData.get("id")) } });
  const amount = invoice.amount;
  const session = await stripe.checkout.sessions.create({
    mode: "payment",
    line_items: [{ quantity: 1, price_data: { currency: "usd", unit_amount: amount * 100, product_data: { name: "Invoice" } } }],
  });
  redirect(session.url!);
}
`,
  }],
]);

describe("the report", () => {
  it("shows the place of a spare without the value", () => {
    const [p] = money.holes(repoOf({ "app/settings.py": 'class Settings(BaseSettings):\n    jwt_secret: str = "bright-harbour-seven"\n' })).get("setting-spare");
    expect(p.text).toBe('jwt_secret: str = "[redacted]"');
  });
  it("every rule says what, why and what to do, without dashes", () => {
    for (const r of Object.values(money.RULES) as { title: string; why: string; fix: string; score: number; cwe: string[] }[]) {
      expect(`${r.title} ${r.why} ${r.fix}`).not.toMatch(/[–—]/);
      expect(r.cwe[0]).toMatch(/^CWE-\d+$/);
    }
  });
});

// Written by a second pair of eyes: correct code that stands as close to a hole as code gets, and the holes next to it.
describe("correct code that looks like a hole", () => {
  it.each<[string, Files]>([
  ["the router is mounted behind the check", {
    "src/app.ts": `import express from "express";
import { verifySignature } from "./middleware/signature";
import webhookRouter from "./routes/webhooks";
const app = express();
app.use("/webhooks", express.raw({ type: "*/*" }), verifySignature, webhookRouter);
`,
    "src/middleware/signature.ts": `import crypto from "node:crypto";
export function verifySignature(req, res, next) {
  const want = crypto.createHmac("sha256", process.env.HOOK_SECRET).update(req.body).digest("hex");
  if (want !== req.get("x-signature")) return res.sendStatus(401);
  next();
}
`,
    "src/routes/webhooks.ts": `import { Router } from "express";
import { db } from "../db";
const router = Router();
router.post("/shipping", async (req, res) => {
  const body = JSON.parse(req.body);
  await db.shipment.update({ where: { id: body.id }, data: { status: body.status } });
  res.sendStatus(200);
});
router.post("/stripe", async (req, res) => {
  const event = JSON.parse(req.body);
  if (event.type === "invoice.paid") await db.account.update({ where: { customer: event.data.object.customer }, data: { active: true } });
  res.sendStatus(200);
});
export default router;
`,
  }],
  ["a Laravel group asks first", {
    "routes/api.php": `<?php
use App\\Http\\Controllers\\CourierWebhookController;

Route::middleware(['verify.courier'])->prefix('webhooks')->group(function () {
    Route::post('/courier', [CourierWebhookController::class, 'handle']);
});
`,
    "app/Http/Controllers/CourierWebhookController.php": `<?php
namespace App\\Http\\Controllers;
class CourierWebhookController extends Controller
{
    public function handle(Request $request)
    {
        $payload = $request->all();
        Shipment::where('tracking', $payload['tracking'])->update(['status' => $payload['status']]);
        return response()->noContent();
    }
}
`,
  }],
  ["a Spring filter asks in front of every webhook", {
    "src/main/java/a/HookFilter.java": `package a;
@Component
public class StripeSignatureFilter extends OncePerRequestFilter {
    protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws IOException, ServletException {
        if (request.getRequestURI().startsWith("/webhooks/")) {
            String signature = request.getHeader("Stripe-Signature");
            if (!checker.valid(body, signature)) { response.sendError(400); return; }
        }
        chain.doFilter(request, response);
    }
}
`,
    "src/main/java/a/WebhookController.java": `package a;
@RestController
@RequestMapping("/webhooks")
public class WebhookController {
    @PostMapping("/stripe")
    public ResponseEntity<Void> stripe(@RequestBody String payload) throws Exception {
        JsonNode event = mapper.readTree(payload);
        if ("invoice.paid".equals(event.get("type").asText())) {
            Account a = accounts.findByCustomer(event.at("/data/object/customer").asText());
            a.setActive(true);
            accounts.save(a);
        }
        return ResponseEntity.ok().build();
    }
}
`,
  }],
  ["people set up where messages go out to", {
    "routes/webhooks.js": `const router = require("express").Router();
router.post("/webhooks", async (req, res) => {
  const { url, events } = req.body;
  const hook = await Webhook.create({ url, events, owner: req.user.id });
  res.json(hook);
});
module.exports = router;
`,
  }],
  ["the order is asked again from PayPal", {
    "app/hooks.py": `@app.route("/webhooks/paypal", methods=["POST"])
def paypal():
    event = request.get_json()
    if event["event_type"] == "CHECKOUT.ORDER.APPROVED":
        r = requests.get(f"https://api-m.paypal.com/v2/checkout/orders/{event['resource']['id']}", headers=headers())
        if r.json()["status"] == "COMPLETED":
            Order.query.filter_by(paypal_id=event["resource"]["id"]).update({"status": "paid"})
            db.session.commit()
    return "", 204
`,
  }],
  ["a parent controller asks (Rails)", {
    "app/controllers/webhooks/base_controller.rb": `module Webhooks
  class BaseController < ActionController::API
    before_action :check_origin

    private

    def check_origin
      head :unauthorized unless Rack::Utils.secure_compare(expected, request.headers["X-Sign"].to_s)
    end
  end
end
`,
    "app/controllers/webhooks/courier_controller.rb": `module Webhooks
  class CourierController < Webhooks::BaseController
    def create
      data = JSON.parse(request.body.read)
      Shipment.find_by!(tracking: data["tracking"]).update!(status: data["status"])
      head :ok
    end
  end
end
`,
  }],
  ["a parent controller asks (PHP)", {
    "app/Http/Controllers/Hooks/SignedController.php": `<?php
abstract class SignedController extends Controller
{
    public function __construct(Request $request)
    {
        abort_unless(hash_equals($this->expected($request), (string) $request->header('X-Signature')), 401);
    }
}
`,
    "app/Http/Controllers/Hooks/CrmWebhookController.php": `<?php
class CrmWebhookController extends SignedController
{
    public function store(Request $request)
    {
        Lead::where('ref', $request->input('ref'))->update(['stage' => $request->input('stage')]);
        return response()->noContent();
    }
}
`,
  }],
  ["a chi group asks first", {
    "api/routes.go": `package api

func (s *Server) routes(r chi.Router) {
	r.Route("/webhooks", func(r chi.Router) {
		r.Use(s.requireSender)
		r.Post("/crm", s.crmHook)
	})
}
`,
    "api/hooks.go": `package api

func (s *Server) requireSender(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("X-Key")), s.key) != 1 {
			w.WriteHeader(401)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func (s *Server) crmHook(w http.ResponseWriter, r *http.Request) {
	var in struct{ Ref, Stage string }
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil {
		w.WriteHeader(400)
		return
	}
	s.db.Exec("UPDATE leads SET stage = $1 WHERE ref = $2", in.Stage, in.Ref)
}
`,
  }],
  ["a step on the route line asks", {
    "server.js": `app.post("/webhook", express.raw({ type: "application/json" }), stripeEvent, async (req, res) => {
  if (req.event.type === "invoice.paid") await db.account.update({ active: true }, { where: { customer: req.event.data.object.customer } });
  res.json(req.body ? { ok: true } : {});
});
`,
    "lib/stripeEvent.js": `function stripeEvent(req, res, next) {
  try {
    req.event = stripe.webhooks.constructEvent(req.body, req.headers["stripe-signature"], process.env.WHSEC);
    next();
  } catch (e) {
    res.status(400).end();
  }
}
module.exports = stripeEvent;
`,
  }],
  ["taken off first, looked at next", {
    "lib/transfer.ts": `export async function transfer(from: string, to: string, amount: number) {
  const sender = await prisma.account.findUniqueOrThrow({ where: { id: from } });
  if (sender.balance < amount) throw new Error("Not enough money");
  return prisma.$transaction(async (tx) => {
    const after = await tx.account.update({ where: { id: from }, data: { balance: { decrement: amount } } });
    if (after.balance < 0) throw new Error("Not enough money");
    await tx.account.update({ where: { id: to }, data: { balance: { increment: amount } } });
  });
}
`,
  }],
  ["the entity counts its versions", {
    "src/main/java/a/Account.java": `package a;
@Entity
public class Account {
    @Id private Long id;
    private BigDecimal balance;
    @Version
    private Long version;
    public BigDecimal getBalance() { return balance; }
    public void setBalance(BigDecimal balance) { this.balance = balance; }
}
`,
    "src/main/java/a/AccountService.java": `package a;
@Service
public class AccountService {
    @Transactional
    public void withdraw(Long id, BigDecimal amount) {
        Account account = accounts.findById(id).orElseThrow();
        if (account.getBalance().compareTo(amount) < 0) throw new IllegalStateException("funds");
        account.setBalance(account.getBalance().subtract(amount));
        accounts.save(account);
    }
}
`,
  }],
  ["the table has a lock_version", {
    "db/schema.rb": `ActiveRecord::Schema.define do
  create_table "products" do |t|
    t.integer "stock", default: 0
    t.integer "lock_version", default: 0
  end
end
`,
    "app/services/reserve.rb": `class Reserve
  def call(product, count)
    raise SoldOut if product.stock < count
    product.update!(stock: product.stock - count)
  rescue ActiveRecord::StaleObjectError
    raise SoldOut
  end
end
`,
  }],
  ["the model saves with optimisticConcurrency", {
    "models/Product.js": `const s = new Schema({ name: String, stock: Number }, { optimisticConcurrency: true });
module.exports = model("Product", s);
`,
    "services/orders.js": `async function take(id, count) {
  const product = await Product.findById(id);
  if (product.stock < count) throw new Error("sold out");
  product.stock -= count;
  await product.save();
}
module.exports = { take };
`,
  }],
  ["bytes left of a stream", {
    "lib/stream.py": `class Upload:
    async def pump(self, src, hasher):
        while self.remaining > 0:
            chunk = await src.read(min(self.remaining, 65536))
            if not chunk:
                break
            hasher.update(chunk)
            self.remaining -= len(chunk)
            hasher.update(b"")
`,
  }],
  ["a class with a balance of its own", {
    "bank.py": `class Account:
    def __init__(self, owner, balance=0):
        self.owner = owner
        self.balance = balance
        self.history = {}

    def withdraw(self, amount):
        if amount > self.balance:
            raise ValueError("Insufficient funds")
        self.balance -= amount
        self.history.update({len(self.history): -amount})
        return self.balance
`,
  }],
  ["a store on the page", {
    "src/stores/credits.ts": `import { create } from "zustand";
export const useCredits = create((set, get) => ({
  credits: 0,
  spend: async (n) => {
    if (get().credits < n) return false;
    await api.post("/credits/spend", { n });
    set({ credits: get().credits - n });
    return true;
  },
}));
`,
  }],
  ["coins on a phone", {
    "app/src/main/java/a/Shop.kt": `package a
import android.content.SharedPreferences
class Shop(private val prefs: SharedPreferences, private val player: Player) {
    fun buy(cost: Int) {
        if (player.coins < cost) return
        player.coins -= cost
        store.save(player)
    }
}
`,
  }],
  ["SQLAlchemy asks again in the update", {
    "app/stock.py": `async def reserve(db, product_id, qty):
    product = await db.get(Product, product_id)
    if product.stock < qty:
        raise SoldOut()
    res = await db.execute(
        update(Product)
        .where(Product.id == product_id, Product.stock >= qty)
        .values(stock=Product.stock - qty)
    )
    if res.rowcount != 1:
        raise SoldOut()
    await db.commit()
`,
  }],
  ["the isolation level stands after the function", {
    "src/spend.ts": `export const spend = (id: string, cost: number) => prisma.$transaction(async (tx) => {
  const user = await tx.user.findUniqueOrThrow({ where: { id } });
  if (user.credits < cost) throw new Error("no credits");
  await tx.user.update({ where: { id }, data: { credits: user.credits - cost } });
}, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
`,
  }],
  ["the time a limit starts over", {
    "lib/limit.ts": `export function headers(left: number, windowMs: number) {
  const reset = String(Date.now() + windowMs);
  return { "X-RateLimit-Remaining": String(left), "X-RateLimit-Reset": String(Date.now() + windowMs), reset };
}
`,
  }],
  ["the code of a booking", {
    "app/bookings.py": `def create_booking(user, slot):
    booking = Booking(user_id=user.id, slot_id=slot.id)
    db.session.add(booking)
    db.session.flush()
    booking.confirmation_code = hashlib.md5(f"{booking.id}{booking.created_at}".encode()).hexdigest()[:8].upper()
    db.session.commit()
    return booking
`,
  }],
  ["the number of a chat or a run", {
    "server/chat.js": `app.post("/chat", async (req, res) => {
  const sessionId = req.body.sessionId || Date.now().toString();
  const history = await store.load(sessionId);
  res.json({ sessionId, reply: await ask(history, req.body.message) });
});
`,
    "train/run.py": `def start():
    session_id = str(int(time.time()))
    os.makedirs(f"logs/{session_id}")
    return session_id
`,
  }],
  ["signed before it goes out", {
    "lib/session.ts": `export function makeSessionToken(user: { id: string; email: string }) {
  const token = Buffer.from(JSON.stringify({ id: user.id, email: user.email })).toString("base64url");
  const mac = createHmac("sha256", process.env.SESSION_SECRET!).update(token).digest("base64url");
  return token + "." + mac;
}
`,
  }],
  ["the second word is what to say when it is missing", {
    "src/config.ts": `const getEnvOrThrow = (name: string, message: string) => {
  const v = process.env[name];
  if (!v) throw new Error(message);
  return v;
};
export const jwtSecret = getEnvOrThrow("JWT_SECRET", "JWT_SECRET is missing, see the readme");
`,
    "conf/conf.go": `package conf

var JWTSecret = mustEnv("JWT_SECRET", "set JWT_SECRET before you start")
`,
  }],
  ["Spring's null, and a place in the class path", {
    "src/main/java/a/Keys.java": `package a;
@Component
public class Keys {
    @Value("\${app.jwt.secret:#{null}}")
    private String secret;
    @Value("\${app.signing.secret:classpath:keys/none}")
    private String signing;
}
`,
  }],
  ["only when DEBUG is on", {
    "project/settings.py": `import environ
env = environ.Env()
DEBUG = env.bool("DEBUG", default=False)
if DEBUG:
    SECRET_KEY = env("SECRET_KEY", default="insecure-for-local-work")
else:
    SECRET_KEY = env("SECRET_KEY")
`,
  }],
  ["a class for development", {
    "config.py": `import os

class Config:
    SQLALCHEMY_TRACK_MODIFICATIONS = False

class DevelopmentConfig(Config):
    DEBUG = True
    SECRET_KEY = os.environ.get("SECRET_KEY", "dev-key-for-local")

class ProductionConfig(Config):
    SECRET_KEY = os.environ["SECRET_KEY"]
`,
  }],
  ["production asks for it without a spare", {
    "config/settings/base.py": `SECRET_KEY = env("DJANGO_SECRET_KEY", default="change-this-please")
`,
    "config/settings/production.py": `from .base import *
SECRET_KEY = env("DJANGO_SECRET_KEY")
`,
  }],
  ["the production profile has no spare", {
    "src/main/resources/application.yml": `app:
  jwt:
    secret: \${JWT_SECRET:local-only-secret-value}
`,
    "src/main/resources/application-prod.yml": `app:
  jwt:
    secret: \${JWT_SECRET}
`,
    "pom.xml": `<project/>`,
  }],
  ["a choice between production and not", {
    "vitest.setup.ts": `process.env.JWT_SECRET ??= "test-secret";
`,
    "src/config/index.ts": `import { getEnv } from "./env";
export const config = {
  jwtSecret: isProd ? getEnv("JWT_SECRET") : getEnv("JWT_SECRET", "local-secret"),
  sessionName: getEnv("SESSION_NAME", "sid"),
};
`,
  }],
  ["a short one is refused", {
    "app/settings.py": `SECRET_KEY = os.environ.get("SECRET_KEY", "unset")
if len(SECRET_KEY) < 32:
    raise RuntimeError("SECRET_KEY must be at least 32 characters")
`,
  }],
  ["an order typed in for a customer", {
    "app/orders.py": `@bp.route("/orders", methods=["POST"])
def new_order():
    data = request.get_json()
    order = Order(customer_id=data["customer_id"], total=data["total"], notes=data.get("notes"))
    db.session.add(order)
    db.session.commit()
    return jsonify(order.to_dict()), 201
`,
  }],
  ["a purchase from a supplier", {
    "app/Http/Controllers/PurchaseController.php": `<?php
class PurchaseController extends Controller
{
    public function store(Request $request)
    {
        Purchase::create([
            'supplier_id' => $request->input('supplier_id'),
            'total' => $request->input('total'),
        ]);
        return back();
    }
}
`,
  }],
  ["a project that takes donations", {
    "package.json": `{"name":"shelter"}`,
    "server/index.js": `const stripe = require("stripe")(process.env.STRIPE_SECRET_KEY);
app.post("/create-payment-intent", async (req, res) => {
  const { amount } = req.body;
  const intent = await stripe.paymentIntents.create({ amount: Math.round(amount * 100), currency: "usd" });
  res.json({ clientSecret: intent.client_secret });
});
`,
    "client/src/pages/Donate.jsx": `export default function Donate() { return null; }
`,
  }],
  ["a payment link the seller makes", {
    "src/links.js": `router.post("/links", async (req, res) => {
  const { title, amount } = req.body;
  const product = await stripe.products.create({ name: title }, { stripeAccount: req.user.stripeAccount });
  const price = await stripe.prices.create({ product: product.id, unit_amount: amount, currency: "eur" }, { stripeAccount: req.user.stripeAccount });
  const link = await stripe.paymentLinks.create({ line_items: [{ price: price.id, quantity: 1 }] }, { stripeAccount: req.user.stripeAccount });
  res.json({ url: link.url });
});
`,
  }],
  ["the whole body is handed to a check", {
    "src/pay.js": `const { assertCart } = require("./cart");
router.post("/pay", async (req, res) => {
  await assertCart(req.body);
  const intent = await stripe.paymentIntents.create({ amount: req.body.total, currency: "usd" });
  res.json({ secret: intent.client_secret });
});
`,
    "src/cart.js": `exports.assertCart = async function assertCart(body) {
  const rows = await db.product.findMany({ where: { id: { in: body.items.map((i) => i.id) } } });
  const total = rows.reduce((s, r) => s + r.price, 0);
  if (body.total !== total) throw new HttpError(409, "prices changed");
};
async function assertCart(body) { return exports.assertCart(body); }
`,
  }],
  ["a step in front checks the prices", {
    "src/routes.js": `const { priceCart } = require("./price");
const { pay } = require("./pay");
router.post("/pay", requireUser, checkCartPrices, pay);
`,
    "src/pay.js": `exports.pay = async (req, res) => {
  const intent = await stripe.paymentIntents.create({ amount: req.body.total, currency: "usd" });
  res.json({ secret: intent.client_secret });
};
`,
  }],
  ["compared after a cast", {
    "app/pay.rb": `class ChargesController < ApplicationController
  def create
    booking = current_user.bookings.find(params[:booking_id])
    return head(:conflict) if params[:amount].to_i != booking.amount_cents
    Stripe::PaymentIntent.create(amount: params[:amount].to_i, currency: "eur")
  end
end
`,
  }],
  ["an order a shop sends over, signed", {
    "app/hooks/shop.py": `@bp.post("/webhooks/shop/orders")
def shop_order():
    raw = request.get_data()
    if not hmac.compare_digest(sign(raw), request.headers.get("X-Shop-Hmac-Sha256", "")):
        abort(401)
    data = request.get_json()
    order = Order(external_id=data["id"], total=data["total_price"], email=data["email"])
    db.session.add(order)
    db.session.commit()
    return "", 200
`,
  }],
  ])("%s", (_, files) => expect(rules(files)).toEqual([]));
});

describe("holes next to a check that is not theirs, and through other hands", () => {
  it.each<[string, string, Files]>([
  ["a guard on the neighbour only (Nest)", "payment-event-unsigned", {
    "src/b.controller.ts": `@Controller('billing')
export class BillingController {
  @Get('me')
  @UseGuards(JwtAuthGuard)
  me(@Req() req) { return this.billing.of(req.user.id); }

  @Post('webhook')
  async webhook(@Body() event: any) {
    if (event.type === 'checkout.session.completed') {
      await this.users.update({ id: event.data.object.client_reference_id }, { plan: 'pro' });
    }
    return { ok: true };
  }
}
`,
  }],
  ["left out of before_action (Rails)", "payment-event-unsigned", {
    "app/controllers/payments_controller.rb": `class PaymentsController < ApplicationController
  before_action :authenticate_user!, except: [:webhook]

  def webhook
    event = JSON.parse(request.body.read)
    if event["type"] == "checkout.session.completed"
      Order.find(event["data"]["object"]["metadata"]["order_id"]).update!(status: "paid")
    end
    head :ok
  end
end
`,
  }],
  ["dependencies on the neighbour only (FastAPI)", "payment-event-unsigned", {
    "app/pay.py": `@router.get("/invoices", dependencies=[Depends(require_auth)])
def invoices(db=Depends(get_db)):
    return db.query(Invoice).all()

@router.post("/webhook")
async def webhook(request: Request, db=Depends(get_db)):
    event = await request.json()
    if event["type"] == "invoice.paid":
        db.query(Account).filter_by(customer=event["data"]["object"]["customer"]).update({"active": True})
        db.commit()
    return {"ok": True}
`,
  }],
  ["a check on another address (Hono)", "payment-event-unsigned", {
    "src/index.ts": `const app = new Hono();
app.use("/api/*", authMiddleware);
app.post("/webhooks/stripe", async (c) => {
  const event = await c.req.json();
  if (event.type === "customer.subscription.deleted") await db.update(users).set({ plan: "free" }).where(eq(users.customerId, event.data.object.customer));
  return c.json({ ok: true });
});
`,
  }],
  ["a PHP page of its own", "payment-event-unsigned", {
    "ipn.php": `<?php
$conn = mysqli_connect('localhost', 'shop', getenv('DB'));
if ($_POST['payment_status'] == 'Completed') {
    $id = (int) $_POST['custom'];
    mysqli_query($conn, "UPDATE orders SET paid = 1 WHERE id = $id");
}
`,
  }],
  ["through a service to Stripe (Nest)", "amount-visitor", {
    "src/pay.controller.ts": `@Controller('payments')
export class PayController {
  constructor(private readonly stripeService: StripeService) {}
  @Post('intent')
  createIntent(@Body() dto: CreateIntentDto) {
    return this.stripeService.createIntent(dto.amount, dto.currency);
  }
}
`,
    "src/stripe.service.ts": `@Injectable()
export class StripeService {
  async createIntent(amount: number, currency: string) {
    const intent = await this.stripe.paymentIntents.create({ amount, currency });
    return { clientSecret: intent.client_secret };
  }
}
`,
  }],
  ["through a service to Razorpay", "amount-visitor", {
    "controllers/order.js": `exports.createOrder = async (req, res) => {
  const { amount } = req.body;
  const order = await razorpayService.createOrder(amount);
  res.json(order);
};
`,
    "services/razorpayService.js": `const Razorpay = require("razorpay");
const instance = new Razorpay({ key_id: process.env.K, key_secret: process.env.S });
async function createOrder(amount) {
  return instance.orders.create({ amount: amount * 100, currency: "INR" });
}
module.exports = { createOrder };
`,
  }],
  ["a PHP page with $_POST", "amount-visitor", {
    "checkout.php": `<?php
require 'vendor/autoload.php';
\\Stripe\\Stripe::setApiKey(getenv('STRIPE_KEY'));
$session = \\Stripe\\Checkout\\Session::create([
    'line_items' => [[
        'price_data' => ['currency' => 'usd', 'product_data' => ['name' => $_POST['name']], 'unit_amount' => $_POST['price'] * 100],
        'quantity' => 1,
    ]],
    'mode' => 'payment',
    'success_url' => 'https://example.com/ok.php',
]);
header('Location: ' . $session->url);
`,
  }],
  ["goods counted by quantity", "balance-race", {
    "api/orders.py": `def place(request):
    product = Product.objects.get(pk=request.data["product"])
    qty = int(request.data["qty"])
    if product.quantity < qty:
        return Response({"error": "sold out"}, status=400)
    product.quantity -= qty
    product.save()
    Order.objects.create(product=product, qty=qty, user=request.user)
    return Response({"ok": True})
`,
  }],
  ["worked out among the values (Go)", "balance-race", {
    "store/wallet.go": `package store

func (s *Store) Pay(ctx context.Context, id string, amount int64) error {
	var balance int64
	if err := s.db.QueryRowContext(ctx, "SELECT balance FROM accounts WHERE id = $1", id).Scan(&balance); err != nil {
		return err
	}
	if balance < amount {
		return ErrFunds
	}
	_, err := s.db.ExecContext(ctx, "UPDATE accounts SET balance = $1 WHERE id = $2", balance-amount, id)
	return err
}
`,
  }],
  ["a Rails model's own column", "balance-race", {
    "app/models/member.rb": `class Member < ApplicationRecord
  def redeem(reward)
    return false if points < reward.cost
    update(points: points - reward.cost)
  end
end
`,
  }],
  ["JSON in base64", "token-from-known", {
    "lib/invite.js": `function createInviteToken(invite) {
  return Buffer.from(JSON.stringify({ email: invite.email, team: invite.teamId })).toString("base64");
}
module.exports = { createInviteToken };
`,
    "inc/reset.php": `<?php
function startReset($user) {
    $token = base64_encode(json_encode(['id' => $user->id, 'email' => $user->email]));
    mail($user->email, 'Reset your password', "https://example.com/reset.php?token=$token");
}
`,
  }],
  ])("%s", (_, rule, files) => expect(rules(files)).toContain(rule));
});

describe("speed", () => {
  it.each([
    ["src/webhooks/a.go", "func hook(w http.ResponseWriter, r *http.Request) { json.Unmarshal(b, &e); db.Exec(e) }\n"],
    ["src/webhooks/a.php", "Order::create(['total' => $_POST['total']]);\n"],
    ["src/webhooks/a.py", "def webhook(request):\n    data = request.json\n    db.save(data)\n"],
  ])("a file of thousands of handlers does not cost more for each one: %s", (path, line) => {
    const repo = repoOf({ [path]: `${path.endsWith("php") ? "<?php " : ""}\n${line.repeat(Math.ceil(300_000 / line.length))}` });
    const from = process.cpuUsage();
    money.holes(repo);
    expect(process.cpuUsage(from).user / 1000).toBeLessThan(2500);
  });
});
