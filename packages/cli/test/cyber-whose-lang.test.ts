// `genclass cyber`: who may do it, and to whose record, in Python, PHP, Ruby, Go, Java and Kotlin (src/cyber/whose-lang.mjs).
// Every rule sees its hole in each language and framework it knows, and the same code with its check stays quiet.
import { describe, expect, it } from "vitest";
import * as whose from "../src/cyber/whose-lang.mjs";
import { isolate } from "./helpers.js";
import { named } from "./cyber-repo.js";

isolate();

type Files = Record<string, string>;
const see = (files: Files) => named(whose as never, files);
/** The hole is named once, at `at`; the same project with `safe` in place of some of its files names nothing. */
function pair(name: string, rule: string, at: string, files: Files, ...safe: Files[]) {
  it(`${name}: the hole`, () => expect(see(files)).toEqual({ [rule]: [at] }));
  safe.forEach((s, i) => it(`${name}: safe${safe.length > 1 ? ` ${i + 1}` : ""}`, () => expect(see({ ...files, ...s })).toEqual({})));
}
const RECORD = "record-any-user";

// ------------------------------------------------------------------------------------------------ Python

const DJ_MODELS = `from django.conf import settings
from django.db import models


class Order(models.Model):
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="orders")
    total = models.DecimalField(max_digits=8, decimal_places=2)
    address = models.TextField()
`;
const djViews = (detail: string) => `from django.contrib.auth.decorators import login_required
from django.shortcuts import get_object_or_404, redirect, render
from django.core.exceptions import PermissionDenied

from .models import Order


@login_required
def order_list(request):
    return render(request, "orders.html", {"orders": Order.objects.filter(user=request.user)})


${detail}`;

describe("genclass cyber: a record by its id only, Python", () => {
  pair(
    "Django, a view", RECORD, "shop/views.py:15",
    { "shop/models.py": DJ_MODELS, "shop/views.py": djViews(`@login_required\ndef order_detail(request, pk):\n    order = get_object_or_404(Order, pk=pk)\n    return render(request, "order.html", {"order": order})\n`) },
    { "shop/views.py": djViews(`@login_required\ndef order_detail(request, pk):\n    order = get_object_or_404(Order, pk=pk, user=request.user)\n    return render(request, "order.html", {"order": order})\n`) },
    { "shop/views.py": djViews(`@login_required\ndef order_detail(request, pk):\n    order = get_object_or_404(Order, pk=pk)\n    if order.user != request.user:\n        raise PermissionDenied\n    return render(request, "order.html", {"order": order})\n`) },
    { "shop/views.py": djViews(`def is_theirs(order, request):\n    return order.user_id == request.user.id\n\n\n@login_required\ndef order_detail(request, pk):\n    order = get_object_or_404(Order, pk=pk)\n    if not is_theirs(order, request):\n        return redirect("orders")\n    return render(request, "order.html", {"order": order})\n`) },
    { "shop/views.py": djViews(`@staff_member_required\ndef order_detail(request, pk):\n    order = get_object_or_404(Order, pk=pk)\n    return render(request, "order.html", {"order": order})\n`) },
    { "shop/views.py": djViews(`def order_detail(request, token):\n    order = get_object_or_404(Order, share_token=token)\n    return render(request, "order.html", {"order": order})\n`) },
  );
  pair(
    "Django, objects.get and delete", RECORD, "shop/views.py:15",
    { "shop/models.py": DJ_MODELS, "shop/views.py": djViews(`@login_required\ndef order_delete(request, order_id):\n    order = Order.objects.get(id=order_id)\n    order.delete()\n    return redirect("orders")\n`) },
    { "shop/views.py": djViews(`@login_required\ndef order_delete(request, order_id):\n    order = request.user.orders.get(id=order_id)\n    order.delete()\n    return redirect("orders")\n`) },
  );
  const cbv = (body: string, bases = "LoginRequiredMixin, DetailView") => djViews(`class OrderDetail(${bases}):\n    model = Order\n${body}`);
  pair(
    "Django, a ready-made view", RECORD, "shop/views.py:14",
    { "shop/models.py": DJ_MODELS, "shop/views.py": cbv("") },
    { "shop/views.py": cbv("\n    def get_queryset(self):\n        return Order.objects.filter(user=self.request.user)\n") },
    { "shop/views.py": cbv("", "LoginRequiredMixin, UserPassesTestMixin, DetailView") },
  );
  const drf = (body: string, perms = "IsAuthenticated") => `from rest_framework import viewsets\nfrom rest_framework.permissions import IsAuthenticated\n\nfrom .models import Order\n\n\nclass OrderViewSet(viewsets.ModelViewSet):\n    queryset = Order.objects.all()\n    serializer_class = OrderSerializer\n    permission_classes = [${perms}]\n${body}`;
  const create = "\n    def perform_create(self, serializer):\n        serializer.save(user=self.request.user)\n";
  pair(
    "Django REST framework, a view set", RECORD, "shop/api.py:8",
    { "shop/models.py": DJ_MODELS, "shop/api.py": drf(create) },
    { "shop/api.py": drf(`${create}\n    def get_queryset(self):\n        return super().get_queryset().filter(user=self.request.user)\n`) },
    { "shop/api.py": drf(create, "IsAuthenticated, IsOwner") },
    { "shop/api.py": drf(create, "IsAdminUser") },
  );
  const flask = (body: string, model = "") => ({
    "app/models.py": `from . import db\n\n\nclass Invoice(db.Model):\n    id = db.Column(db.Integer, primary_key=True)\n    user_id = db.Column(db.Integer, db.ForeignKey("user.id"), nullable=False)\n    amount = db.Column(db.Integer)\n${model}`,
    "app/invoices.py": `from flask import Blueprint, abort, jsonify, render_template, request\nfrom flask_login import current_user, login_required\n\nfrom . import db\nfrom .models import Invoice\n\nbp = Blueprint("invoices", __name__)\n\n\n@bp.route("/invoices")\n@login_required\ndef index():\n    rows = Invoice.query.filter_by(user_id=current_user.id).all()\n    return render_template("invoices.html", rows=rows)\n\n\n${body}`,
  });
  pair(
    "Flask-SQLAlchemy", RECORD, "app/invoices.py:20",
    flask(`@bp.route("/invoices/<int:invoice_id>")\n@login_required\ndef show(invoice_id):\n    invoice = Invoice.query.get_or_404(invoice_id)\n    return render_template("invoice.html", invoice=invoice)\n`),
    flask(`@bp.route("/invoices/<int:invoice_id>")\n@login_required\ndef show(invoice_id):\n    invoice = Invoice.query.filter_by(id=invoice_id, user_id=current_user.id).first_or_404()\n    return render_template("invoice.html", invoice=invoice)\n`),
    flask(`@bp.route("/invoices/<int:invoice_id>")\n@login_required\ndef show(invoice_id):\n    invoice = Invoice.query.get_or_404(invoice_id)\n    if invoice.user_id != current_user.id:\n        abort(404)\n    return render_template("invoice.html", invoice=invoice)\n`),
    flask(`@bp.route("/invoices/<int:invoice_id>")\n@login_required\ndef show(invoice_id):\n    invoice = Invoice.query.get_or_404(invoice_id)\n    if invoice not in current_user.invoices:\n        abort(404)\n    return render_template("invoice.html", invoice=invoice)\n`),
    flask(`@bp.route("/invoices/<int:invoice_id>")\n@login_required\n@admin_required\ndef show(invoice_id):\n    invoice = Invoice.query.get_or_404(invoice_id)\n    return render_template("invoice.html", invoice=invoice)\n`),
    flask(`@bp.route("/invoices/<uuid:invoice_id>")\n@login_required\ndef show(invoice_id: UUID):\n    invoice = Invoice.query.get_or_404(invoice_id)\n    return render_template("invoice.html", invoice=invoice)\n`),
  );
  pair(
    "Flask, the id from the body", RECORD, "app/invoices.py:21",
    flask(`@bp.post("/invoices/delete")\n@login_required\ndef remove():\n    invoice_id = request.json.get("id")\n    db.session.delete(db.session.get(Invoice, invoice_id))\n    db.session.commit()\n    return jsonify(ok=True)\n`),
    flask(`@bp.post("/invoices/delete")\n@login_required\ndef remove():\n    invoice_id = request.json.get("id")\n    Invoice.query.filter_by(id=invoice_id, user_id=current_user.id).delete()\n    db.session.commit()\n    return jsonify(ok=True)\n`),
  );
  const fast = (body: string, more = "") => ({
    "app/models.py": `from sqlalchemy import ForeignKey\nfrom sqlalchemy.orm import Mapped, mapped_column\nfrom .db import Base\n\n\nclass Document(Base):\n    __tablename__ = "documents"\n    id: Mapped[int] = mapped_column(primary_key=True)\n    owner_id: Mapped[int] = mapped_column(ForeignKey("users.id"))\n    title: Mapped[str]\n`,
    "app/routes/documents.py": `from fastapi import APIRouter, Depends, HTTPException\nfrom sqlalchemy import select\n\nfrom ..deps import get_current_user, get_db\nfrom ..models import Document, User\n\nrouter = APIRouter(prefix="/documents")\n\n\n@router.get("")\nasync def mine(db=Depends(get_db), current_user: User = Depends(get_current_user)):\n    return (await db.execute(select(Document).where(Document.owner_id == current_user.id))).scalars().all()\n\n\n${body}`,
    ...(more ? { "app/services/documents.py": more } : {}),
  });
  pair(
    "FastAPI, SQLAlchemy 2", RECORD, "app/routes/documents.py:17",
    fast(`@router.get("/{document_id}")\nasync def read(document_id: int, db=Depends(get_db), current_user: User = Depends(get_current_user)):\n    result = await db.execute(select(Document).where(Document.id == document_id))\n    document = result.scalar_one_or_none()\n    if document is None:\n        raise HTTPException(status_code=404)\n    return document\n`),
    fast(`@router.get("/{document_id}")\nasync def read(document_id: int, db=Depends(get_db), current_user: User = Depends(get_current_user)):\n    result = await db.execute(\n        select(Document).where(Document.id == document_id, Document.owner_id == current_user.id)\n    )\n    return result.scalar_one_or_none()\n`),
    fast(`@router.get("/{document_id}")\nasync def read(document_id: int, db=Depends(get_db), current_user: User = Depends(get_current_user)):\n    document = await db.get(Document, document_id)\n    if not document or (not current_user.is_superuser and document.owner_id != current_user.id):\n        raise HTTPException(status_code=404)\n    return document\n`),
    fast(`@router.get("/{document_id}", dependencies=[Depends(document_owner)])\nasync def read(document_id: int, db=Depends(get_db), current_user: User = Depends(get_current_user)):\n    return await db.get(Document, document_id)\n`),
  );
  pair(
    "FastAPI, one step into a service", RECORD, "app/routes/documents.py:17",
    fast(`@router.delete("/{document_id}")\ndef remove(document_id: int, db=Depends(get_db), user: User = Depends(get_current_user)):\n    delete_document(db, document_id)\n    return {"ok": True}\n`, `from ..models import Document\n\n\ndef delete_document(db, document_id: int):\n    document = db.query(Document).filter(Document.id == document_id).first()\n    db.delete(document)\n    db.commit()\n`),
    fast(`@router.delete("/{document_id}")\ndef remove(document_id: int, db=Depends(get_db), user: User = Depends(get_current_user)):\n    delete_document(db, document_id, user)\n    return {"ok": True}\n`, `from ..models import Document\n\n\ndef delete_document(db, document_id: int, user):\n    document = db.query(Document).filter(Document.id == document_id, Document.owner_id == user.id).first()\n    db.delete(document)\n    db.commit()\n`),
  );
  const raw = (body: string, sql = "") => ({
    "schema.sql": `CREATE TABLE notes (\n  id INTEGER PRIMARY KEY,\n  user_id INTEGER NOT NULL REFERENCES users (id),\n  body TEXT NOT NULL\n);\n${sql}`,
    "app.py": `import sqlite3\nfrom flask import Flask, g, session, abort\n\napp = Flask(__name__)\n\n\n@app.get("/notes")\n@login_required\ndef notes():\n    return g.db.execute("SELECT * FROM notes WHERE user_id = ?", (session["user_id"],)).fetchall()\n\n\n${body}`,
  });
  pair(
    "SQL in a view", RECORD, "app.py:16",
    raw(`@app.get("/notes/<int:note_id>")\n@login_required\ndef note(note_id):\n    row = g.db.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()\n    return dict(row)\n`),
    raw(`@app.get("/notes/<int:note_id>")\n@login_required\ndef note(note_id):\n    row = g.db.execute("SELECT * FROM notes WHERE id = ? AND user_id = ?", (note_id, session["user_id"])).fetchone()\n    return dict(row)\n`),
    raw(`@app.get("/notes/<int:note_id>")\n@login_required\ndef note(note_id):\n    row = g.db.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()\n    if row["user_id"] != session["user_id"]:\n        abort(403)\n    return dict(row)\n`),
    raw(`@app.get("/notes/<int:note_id>")\n@login_required\ndef note(note_id):\n    row = g.db.execute("SELECT * FROM notes WHERE id = ?", (note_id,)).fetchone()\n    return dict(row)\n`, "ALTER TABLE notes ENABLE ROW LEVEL SECURITY;\n"),
  );
  it("a helper that asks for the author before the row is written", () => {
    expect(see({
      "schema.sql": "CREATE TABLE post (\n  id INTEGER PRIMARY KEY,\n  author_id INTEGER NOT NULL,\n  body TEXT\n);\n",
      "blog.py": `from flask import Blueprint, g, abort, request\nbp = Blueprint("blog", __name__)\n\n\ndef get_post(id):\n    post = get_db().execute("SELECT * FROM post WHERE id = ?", (id,)).fetchone()\n    if post["author_id"] != g.user["id"]:\n        abort(403)\n    return post\n\n\n@bp.route("/mine")\n@login_required\ndef mine():\n    return get_db().execute("SELECT * FROM post WHERE author_id = ?", (g.user["id"],)).fetchall()\n\n\n@bp.route("/<int:id>/delete", methods=("POST",))\n@login_required\ndef delete(id):\n    get_post(id)\n    get_db().execute("DELETE FROM post WHERE id = ?", (id,))\n    return "ok"\n`,
    })).toEqual({});
  });
  it("records that belong to nobody signed in, and public ones, are not named", () => {
    // the customer of an order in the shop's own back room is not the person signed in
    expect(see({ "shop/models.py": DJ_MODELS.replace("user =", "customer ="), "shop/views.py": `from django.contrib.auth.decorators import login_required\nfrom .models import Order\n\n\n@login_required\ndef orders(request, customer_id):\n    return render(request, "o.html", {"o": Order.objects.filter(customer_id=customer_id)})\n\n\n@login_required\ndef order(request, pk):\n    return render(request, "o.html", {"o": get_object_or_404(Order, pk=pk)})\n` })).toEqual({});
    expect(see({ "blog/models.py": "from django.db import models\n\n\nclass Post(models.Model):\n    author = models.ForeignKey(\"auth.User\", on_delete=models.CASCADE)\n    title = models.CharField(max_length=80)\n", "blog/views.py": `from django.contrib.auth.decorators import login_required\nfrom .models import Post\n\n\n@login_required\ndef mine(request):\n    return render(request, "p.html", {"p": Post.objects.filter(author=request.user)})\n\n\n@login_required\ndef read(request, pk):\n    return render(request, "p.html", {"p": get_object_or_404(Post, pk=pk)})\n` })).toEqual({});
  });
});

// --------------------------------------------------------------------------------------------------- PHP

const PHP_ORDER = `<?php\n\nnamespace App\\Models;\n\nuse Illuminate\\Database\\Eloquent\\Model;\n\nclass Order extends Model\n{\n    protected $fillable = ['total', 'address'];\n\n    public function user()\n    {\n        return $this->belongsTo(User::class);\n    }\n}\n`;
const PHP_USER = (fillable: string) => `<?php\n\nnamespace App\\Models;\n\nuse Illuminate\\Foundation\\Auth\\User as Authenticatable;\n\nclass User extends Authenticatable\n{\n    protected $fillable = [${fillable}];\n\n    public function orders()\n    {\n        return $this->hasMany(Order::class);\n    }\n}\n`;
const phpController = (name: string, body: string) => `<?php\n\nnamespace App\\Http\\Controllers;\n\nuse App\\Models\\Order;\nuse Illuminate\\Http\\Request;\n\nclass ${name} extends Controller\n{\n    public function index(Request $request)\n    {\n        return view('orders.index', ['orders' => $request->user()->orders()->latest()->get()]);\n    }\n\n${body}}\n`;
const ROUTES = (more: string) => `<?php\n\nuse Illuminate\\Support\\Facades\\Route;\n\nRoute::middleware('auth')->group(function () {\n    Route::get('/orders', [OrderController::class, 'index']);\n${more}});\n`;

describe("genclass cyber: a record by its id only, PHP", () => {
  const laravel = (body: string, route = "    Route::get('/orders/{order}', [OrderController::class, 'show']);\n") => ({ "app/Models/Order.php": PHP_ORDER, "app/Models/User.php": PHP_USER("'name', 'email'"), "routes/web.php": ROUTES(route), "app/Http/Controllers/OrderController.php": phpController("OrderController", body) });
  pair(
    "Laravel, the record in the parameters", RECORD, "app/Http/Controllers/OrderController.php:15",
    laravel("    public function show(Order $order)\n    {\n        return view('orders.show', compact('order'));\n    }\n"),
    laravel("    public function show(Order $order)\n    {\n        $this->authorize('view', $order);\n        return view('orders.show', compact('order'));\n    }\n"),
    laravel("    public function show(Request $request, Order $order)\n    {\n        abort_unless($order->user_id === $request->user()->id, 404);\n        return view('orders.show', compact('order'));\n    }\n"),
    laravel("    public function show(Order $order)\n    {\n        return view('orders.show', compact('order'));\n    }\n", "    Route::get('/orders/{order}', [OrderController::class, 'show'])->can('view', 'order');\n"),
    laravel("    public function __construct()\n    {\n        $this->authorizeResource(Order::class, 'order');\n    }\n\n    public function show(Order $order)\n    {\n        return view('orders.show', compact('order'));\n    }\n"),
  );
  pair(
    "Laravel, findOrFail", RECORD, "app/Http/Controllers/OrderController.php:17",
    laravel("    public function show($id)\n    {\n        $order = Order::with('lines')->findOrFail($id);\n        return view('orders.show', compact('order'));\n    }\n", "    Route::resource('orders', OrderController::class)->only(['show']);\n"),
    laravel("    public function show($id)\n    {\n        $order = auth()->user()->orders()->with('lines')->findOrFail($id);\n        return view('orders.show', compact('order'));\n    }\n", "    Route::resource('orders', OrderController::class)->only(['show']);\n"),
    laravel("    public function show($id)\n    {\n        $order = Order::where('user_id', auth()->id())->findOrFail($id);\n        return view('orders.show', compact('order'));\n    }\n", "    Route::resource('orders', OrderController::class)->only(['show']);\n"),
    laravel("    public function show($id)\n    {\n        $order = Order::findOrFail($id);\n        Gate::authorize('view', $order);\n        return view('orders.show', compact('order'));\n    }\n", "    Route::resource('orders', OrderController::class)->only(['show']);\n"),
  );
  const plain = (body: string) => ({
    "schema.sql": "CREATE TABLE invoices (\n  id INT PRIMARY KEY,\n  customer_id INT NOT NULL,\n  pdf VARCHAR(200)\n);\n",
    "public/invoices.php": `<?php\nsession_start();\nif (!isset($_SESSION['customer_id'])) { header('Location: /login.php'); exit; }\n$stmt = $pdo->prepare('SELECT * FROM invoices WHERE customer_id = ?');\n$stmt->execute([$_SESSION['customer_id']]);\nforeach ($stmt as $row) echo $row['id'];\n`,
    "public/invoice.php": `<?php\nsession_start();\nif (!isset($_SESSION['customer_id'])) { header('Location: /login.php'); exit; }\n${body}`,
  });
  pair(
    "plain PHP, PDO", RECORD, "public/invoice.php:5",
    plain("$id = (int) $_GET['id'];\n$stmt = $pdo->prepare('SELECT * FROM invoices WHERE id = :id');\n$stmt->execute(['id' => $id]);\n$invoice = $stmt->fetch();\nreadfile($invoice['pdf']);\n"),
    plain("$id = (int) $_GET['id'];\n$stmt = $pdo->prepare('SELECT * FROM invoices WHERE id = :id AND customer_id = :me');\n$stmt->execute(['id' => $id, 'me' => $_SESSION['customer_id']]);\n$invoice = $stmt->fetch();\nreadfile($invoice['pdf']);\n"),
    plain("$id = (int) $_GET['id'];\n$stmt = $pdo->prepare('SELECT * FROM invoices WHERE id = :id');\n$stmt->execute(['id' => $id]);\n$invoice = $stmt->fetch();\nif ($invoice['customer_id'] != $_SESSION['customer_id']) { die('Not found'); }\nreadfile($invoice['pdf']);\n"),
  );
  pair(
    "plain PHP, mysqli", RECORD, "public/invoice.php:4",
    plain("$stmt = $conn->prepare(\"SELECT * FROM invoices WHERE id = ?\");\n$stmt->bind_param('i', $_GET['id']);\n$stmt->execute();\nreadfile($stmt->get_result()->fetch_assoc()['pdf']);\n"),
    plain("$stmt = $conn->prepare(\"SELECT * FROM invoices WHERE id = ? AND customer_id = ?\");\n$stmt->bind_param('ii', $_GET['id'], $_SESSION['customer_id']);\n$stmt->execute();\nreadfile($stmt->get_result()->fetch_assoc()['pdf']);\n"),
  );
});

// -------------------------------------------------------------------------------------------------- Ruby

const RAILS = {
  "db/schema.rb": 'ActiveRecord::Schema[8.0].define(version: 1) do\n  create_table "users" do |t|\n    t.string "email", null: false\n    t.boolean "admin", default: false\n    t.integer "credits", default: 0\n  end\n\n  create_table "invoices" do |t|\n    t.bigint "user_id", null: false\n    t.integer "total_cents"\n  end\nend\n',
  "app/models/user.rb": "class User < ApplicationRecord\n  has_many :invoices\nend\n",
  "app/models/invoice.rb": "class Invoice < ApplicationRecord\n  belongs_to :user\nend\n",
  "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\n  before_action :authenticate_user!\nend\n",
};
const invoices = (body: string) => ({ ...RAILS, "app/controllers/invoices_controller.rb": `class InvoicesController < ApplicationController\n${body}end\n` });
const INDEX = "  def index\n    @invoices = current_user.invoices.order(:id)\n  end\n\n";

describe("genclass cyber: a record by its id only, Ruby", () => {
  pair(
    "Rails, in the action", RECORD, "app/controllers/invoices_controller.rb:7",
    invoices(`${INDEX}  def show\n    @invoice = Invoice.find(params[:id])\n  end\n`),
    invoices(`${INDEX}  def show\n    @invoice = current_user.invoices.find(params[:id])\n  end\n`),
    invoices(`${INDEX}  def show\n    @invoice = Invoice.find(params[:id])\n    authorize @invoice\n  end\n`),
    invoices(`${INDEX}  def show\n    @invoice = Invoice.find_by!(id: params[:id], user: current_user)\n  end\n`),
    invoices(`${INDEX}  def show\n    @invoice = Invoice.find(params[:id])\n    redirect_to root_path unless @invoice.user == current_user\n  end\n`),
  );
  pair(
    "Rails, in a filter", RECORD, "app/controllers/invoices_controller.rb:18",
    invoices(`  before_action :set_invoice, only: %i[show destroy]\n\n${INDEX}  def show\n  end\n\n  def destroy\n    @invoice.destroy\n  end\n\n  private\n\n  def set_invoice\n    @invoice = Invoice.find(params[:id])\n  end\n`),
    invoices(`  before_action :set_invoice, only: %i[show destroy]\n  before_action :correct_user, only: %i[show destroy]\n\n${INDEX}  def show\n  end\n\n  private\n\n  def set_invoice\n    @invoice = Invoice.find(params[:id])\n  end\n\n  def correct_user\n    redirect_to root_path if @invoice.user != current_user\n  end\n`),
    invoices(`  load_and_authorize_resource\n  before_action :set_invoice, only: %i[show destroy]\n\n${INDEX}  def show\n  end\n\n  private\n\n  def set_invoice\n    @invoice = Invoice.find(params[:id])\n  end\n`),
  );
});

// ---------------------------------------------------------------------------------------------------- Go

const GIN_MAIN = (admin = "") => `package main\n\nimport (\n\t"github.com/gin-gonic/gin"\n\n\t"shop/handlers"\n\t"shop/middleware"\n)\n\nfunc main() {\n\tr := gin.Default()\n\tapi := r.Group("/api")\n\tapi.Use(middleware.AuthRequired())\n\t{\n\t\tapi.GET("/orders", handlers.ListOrders)\n\t\tapi.GET("/orders/:id", handlers.GetOrder)\n${admin}\t}\n\tr.Run()\n}\n`;
const GO_MODEL = `package models\n\nimport "gorm.io/gorm"\n\ntype Order struct {\n\tgorm.Model\n\tUserID  uint   \`json:"user_id"\`\n\tAddress string \`json:"address"\`\n\tTotal   int    \`json:"total"\`\n}\n\ntype User struct {\n\tgorm.Model\n\tName    string \`json:"name"\`\n\tEmail   string \`json:"email"\`\n\tIsAdmin bool   \`json:"is_admin"\`\n}\n`;
const ginOrders = (get: string) => `package handlers\n\nimport (\n\t"net/http"\n\n\t"github.com/gin-gonic/gin"\n\n\t"shop/db"\n\t"shop/models"\n)\n\nfunc ListOrders(c *gin.Context) {\n\tvar orders []models.Order\n\tdb.DB.Where("user_id = ?", c.GetUint("userID")).Find(&orders)\n\tc.JSON(http.StatusOK, orders)\n}\n\n${get}`;

describe("genclass cyber: a record by its id only, Go", () => {
  const gin = (get: string) => ({ "main.go": GIN_MAIN(), "models/models.go": GO_MODEL, "middleware/auth.go": 'package middleware\n\nfunc AuthRequired() gin.HandlerFunc {\n\treturn func(c *gin.Context) {\n\t\tif c.GetHeader("Authorization") == "" {\n\t\t\tc.AbortWithStatus(401)\n\t\t}\n\t}\n}\n', "handlers/orders.go": ginOrders(get) });
  pair(
    "gin and gorm", RECORD, "handlers/orders.go:20",
    gin('func GetOrder(c *gin.Context) {\n\tvar order models.Order\n\tif err := db.DB.First(&order, c.Param("id")).Error; err != nil {\n\t\tc.JSON(http.StatusNotFound, gin.H{"error": "not found"})\n\t\treturn\n\t}\n\tc.JSON(http.StatusOK, order)\n}\n'),
    gin('func GetOrder(c *gin.Context) {\n\tvar order models.Order\n\tif err := db.DB.Where("user_id = ?", c.GetUint("userID")).First(&order, c.Param("id")).Error; err != nil {\n\t\tc.JSON(http.StatusNotFound, gin.H{"error": "not found"})\n\t\treturn\n\t}\n\tc.JSON(http.StatusOK, order)\n}\n'),
    gin('func GetOrder(c *gin.Context) {\n\tvar order models.Order\n\tif err := db.DB.First(&order, c.Param("id")).Error; err != nil {\n\t\tc.JSON(http.StatusNotFound, gin.H{"error": "not found"})\n\t\treturn\n\t}\n\tif order.UserID != c.GetUint("userID") {\n\t\tc.Status(http.StatusNotFound)\n\t\treturn\n\t}\n\tc.JSON(http.StatusOK, order)\n}\n'),
  );
  const std = (get: string, store: string) => ({
    "schema.sql": "create table tickets (\n  id bigserial primary key,\n  user_id bigint not null references users (id),\n  subject text not null\n);\n",
    "server/routes.go": 'package server\n\nimport "net/http"\n\nfunc (s *Server) Routes() http.Handler {\n\tmux := http.NewServeMux()\n\tmux.Handle("GET /tickets", s.requireUser(http.HandlerFunc(s.listTickets)))\n\tmux.Handle("GET /tickets/{id}", s.requireUser(http.HandlerFunc(s.getTicket)))\n\treturn mux\n}\n\nfunc (s *Server) requireUser(next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {\n\t\tif userFrom(r) == nil {\n\t\t\thttp.Error(w, "sign in", http.StatusUnauthorized)\n\t\t\treturn\n\t\t}\n\t\tnext.ServeHTTP(w, r)\n\t})\n}\n',
    "server/tickets.go": `package server\n\nimport "net/http"\n\nfunc (s *Server) listTickets(w http.ResponseWriter, r *http.Request) {\n\tuser := userFrom(r)\n\trows, _ := s.db.Query("SELECT id, subject FROM tickets WHERE user_id = $1", user.ID)\n\twrite(w, rows)\n}\n\n${get}`,
    "server/store.go": `package server\n\nfunc (s *Server) ticketByID(id int64${store}) (Ticket, error) {\n\tvar t Ticket\n${store ? '\terr := s.db.QueryRow("SELECT id, subject FROM tickets WHERE id = $1 AND user_id = $2", id, userID).Scan(&t.ID, &t.Subject)' : '\terr := s.db.QueryRow("SELECT id, subject FROM tickets WHERE id = $1", id).Scan(&t.ID, &t.Subject)'}\n\treturn t, err\n}\n`,
  });
  pair(
    "net/http, one step into a store", RECORD, "server/tickets.go:13",
    std('func (s *Server) getTicket(w http.ResponseWriter, r *http.Request) {\n\tid, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)\n\tt, err := s.ticketByID(id)\n\tif err != nil {\n\t\thttp.NotFound(w, r)\n\t\treturn\n\t}\n\twrite(w, t)\n}\n', ""),
    std('func (s *Server) getTicket(w http.ResponseWriter, r *http.Request) {\n\tid, _ := strconv.ParseInt(r.PathValue("id"), 10, 64)\n\tt, err := s.ticketByID(id, userFrom(r).ID)\n\tif err != nil {\n\t\thttp.NotFound(w, r)\n\t\treturn\n\t}\n\twrite(w, t)\n}\n', ", userID int64"),
  );
});

// ------------------------------------------------------------------------------------------------- Java and Kotlin

const JAVA_ORDER = "package shop.orders;\n\nimport jakarta.persistence.*;\n\n@Entity\n@Table(name = \"orders\")\npublic class Order {\n    @Id\n    @GeneratedValue\n    private Long id;\n    @ManyToOne\n    private User user;\n    private String address;\n    private BigDecimal total;\n\n    public User getUser() {\n        return user;\n    }\n}\n";
const JAVA_REPO = "package shop.orders;\n\npublic interface OrderRepository extends JpaRepository<Order, Long> {\n    List<Order> findByUserId(Long userId);\n    Optional<Order> findByIdAndUserId(Long id, Long userId);\n}\n";
const javaSecurity = (more = "") => `package shop.config;\n\n@Configuration\npublic class SecurityConfig {\n    @Bean\n    SecurityFilterChain web(HttpSecurity http) throws Exception {\n        http.authorizeHttpRequests(auth -> auth\n            .requestMatchers("/login", "/register").permitAll()\n${more}            .anyRequest().authenticated());\n        return http.build();\n    }\n}\n`;
const javaOrders = (get: string, head = "") => `package shop.orders;\n\n@RestController\n@RequestMapping("/api/orders")\npublic class OrderController {\n    private final OrderRepository orderRepository;\n    private final OrderService orderService;\n\n    @GetMapping\n    public List<Order> mine(@AuthenticationPrincipal AppUser user) {\n        return orderRepository.findByUserId(user.getId());\n    }\n\n    @GetMapping("/{id}")${head}\n${get}}\n`;

describe("genclass cyber: a record by its id only, Java and Kotlin", () => {
  const spring = (get: string, head = "", service = "") => ({ "src/main/java/shop/orders/Order.java": JAVA_ORDER, "src/main/java/shop/orders/OrderRepository.java": JAVA_REPO, "src/main/java/shop/config/SecurityConfig.java": javaSecurity(), "src/main/java/shop/orders/OrderController.java": javaOrders(get, head), ...(service ? { "src/main/java/shop/orders/OrderService.java": service } : {}) });
  pair(
    "Spring Data", RECORD, "src/main/java/shop/orders/OrderController.java:16",
    spring("    public Order one(@PathVariable Long id) {\n        return orderRepository.findById(id).orElseThrow();\n    }\n"),
    spring("    public Order one(@PathVariable Long id, @AuthenticationPrincipal AppUser user) {\n        return orderRepository.findByIdAndUserId(id, user.getId()).orElseThrow();\n    }\n"),
    spring("    public Order one(@PathVariable Long id, @AuthenticationPrincipal AppUser user) {\n        Order order = orderRepository.findById(id).orElseThrow();\n        if (!order.getUser().getId().equals(user.getId())) {\n            throw new ResponseStatusException(HttpStatus.NOT_FOUND);\n        }\n        return order;\n    }\n"),
    spring("    public Order one(@PathVariable Long id) {\n        return orderRepository.findById(id).orElseThrow();\n    }\n", '\n    @PreAuthorize("@orderGuard.owns(#id)")'),
    spring("    public Order one(@PathVariable Long id) {\n        return orderRepository.findById(id).orElseThrow();\n    }\n", "\n    @PreAuthorize(\"hasRole('ADMIN')\")"),
    spring("    public Order one(@PathVariable UUID id) {\n        return orderRepository.findById(id).orElseThrow();\n    }\n"),
  );
  pair(
    "Spring, one step into a service", RECORD, "src/main/java/shop/orders/OrderController.java:16",
    spring("    public Order one(@PathVariable Long id) {\n        return orderService.getOrder(id);\n    }\n", "", "package shop.orders;\n\n@Service\npublic class OrderService {\n    private final OrderRepository orders;\n\n    public Order getOrder(Long id) {\n        return orders.findById(id).orElseThrow();\n    }\n}\n"),
    spring("    public Order one(@PathVariable Long id) {\n        return orderService.getOrder(id);\n    }\n", "", "package shop.orders;\n\n@Service\npublic class OrderService {\n    private final OrderRepository orders;\n\n    public Order getOrder(Long id) {\n        Order order = orders.findById(id).orElseThrow();\n        if (!order.getUser().getUsername().equals(SecurityContextHolder.getContext().getAuthentication().getName())) {\n            throw new AccessDeniedException(\"no\");\n        }\n        return order;\n    }\n}\n"),
  );
  const kotlin = (get: string) => ({
    "src/main/kotlin/shop/Order.kt": "package shop\n\n@Entity\nclass Order(\n    @Id @GeneratedValue var id: Long? = null,\n    var ownerId: Long,\n    var address: String,\n)\n\ninterface OrderRepository : JpaRepository<Order, Long> {\n    fun findByOwnerId(ownerId: Long): List<Order>\n    fun findByIdAndOwnerId(id: Long, ownerId: Long): Order?\n}\n",
    "src/main/kotlin/shop/OrderController.kt": `package shop\n\n@RestController\n@RequestMapping("/orders")\nclass OrderController(private val orders: OrderRepository) {\n    @GetMapping\n    fun mine(@AuthenticationPrincipal user: AppUser): List<Order> = orders.findByOwnerId(user.id)\n\n    @GetMapping("/{id}")\n${get}}\n`,
  });
  pair(
    "Kotlin", RECORD, "src/main/kotlin/shop/OrderController.kt:11",
    kotlin("    fun one(@PathVariable id: Long, @AuthenticationPrincipal user: AppUser): Order {\n        return orders.findById(id).orElseThrow()\n    }\n"),
    kotlin("    fun one(@PathVariable id: Long, @AuthenticationPrincipal user: AppUser): Order {\n        return orders.findByIdAndOwnerId(id, user.id) ?: throw NotFound()\n    }\n"),
  );
});

// ------------------------------------------------------------------------------- a staff route outside the staff's check

const OPEN = "staff-route-open";
const ANY = "staff-route-any-user";

describe("genclass cyber: a staff route left out", () => {
  const api = (reports: string, router = "router = APIRouter()") => ({
    "app/deps.py": "def get_current_user():\n    raise HTTPException(401)\n\n\ndef require_admin(user=Depends(get_current_user)):\n    if not user.is_admin:\n        raise HTTPException(403)\n    return user\n",
    "app/main.py": `from fastapi import Depends, FastAPI\nfrom app.deps import get_current_user, require_admin\nfrom app.routers import items\nfrom app.routers.admin import exports, users\n\napp = FastAPI()\napp.include_router(items.router, prefix="/api/items")\napp.include_router(users.router, prefix="/api/admin/users", dependencies=[Depends(require_admin)])\n${reports}\n`,
    "app/routers/items.py": 'from fastapi import APIRouter\nrouter = APIRouter()\n\n\n@router.get("/")\ndef items():\n    return []\n',
    "app/routers/admin/users.py": 'from fastapi import APIRouter\nrouter = APIRouter()\n\n\n@router.get("/")\ndef users(db=Depends(get_db)):\n    return db.query(User).all()\n',
    "app/routers/admin/exports.py": `from fastapi import APIRouter\n${router}\n\n\n@router.get("/customers.csv")\ndef customers(db=Depends(get_db)):\n    return csv_of(db.query(User.email, User.phone).all())\n`,
  });
  pair(
    "FastAPI, a router without the dependency", OPEN, "app/main.py:9",
    api('app.include_router(exports.router, prefix="/api/admin/exports")'),
    api('app.include_router(exports.router, prefix="/api/admin/exports", dependencies=[Depends(require_admin)])'),
    api('app.include_router(exports.router, prefix="/api/admin/exports")', "router = APIRouter(dependencies=[Depends(require_admin)])"),
  );
  pair(
    "FastAPI, a router that only asks for an account", ANY, "app/main.py:9",
    api('app.include_router(exports.router, prefix="/api/admin/exports", dependencies=[Depends(get_current_user)])'),
    api('app.include_router(exports.router, prefix="/api/exports", dependencies=[Depends(require_admin)])'),
  );
  it("FastAPI: public pages next to a staff router of the same name are not named", () => {
    expect(see({ ...api(""), "app/main.py": 'from fastapi import Depends, FastAPI\nfrom app.routers import items\nfrom app.routers.admin import users\n\napp = FastAPI()\napp.include_router(users.router, prefix="/products", dependencies=[Depends(require_admin)])\napp.include_router(items.router, prefix="/products")\n' })).toEqual({});
  });
  const manage = (last: string) => ({ "shop/staff_views.py": `from django.contrib.admin.views.decorators import staff_member_required\nfrom django.contrib.auth.decorators import login_required\n\n\n@staff_member_required\ndef orders(request):\n    return render(request, "o.html", {"o": Order.objects.all()})\n\n\n@staff_member_required\ndef refund(request, pk):\n    Order.objects.filter(pk=pk).update(refunded=True)\n    return redirect("orders")\n\n\n${last}\ndef export_customers(request):\n    return csv_response(User.objects.values_list("email", "phone"))\n` });
  pair("Django, one view without the decorator", ANY, "shop/staff_views.py:17", manage("@login_required"), manage("@staff_member_required"), manage("@permission_required('shop.export')"));
  const flask = (route: string, hook = "") => ({ "app/admin.py": `from flask import Blueprint\nfrom .auth import admin_required\nbp = Blueprint("admin", __name__, url_prefix="/admin")\n${hook}\n@bp.route("/users")\n@admin_required\ndef users():\n    return dump(User.query.all())\n\n\n@bp.route("/users/<int:id>/ban", methods=["POST"])\n@admin_required\ndef ban(id):\n    return "ok"\n\n\n${route}` });
  pair(
    "Flask, one route without the decorator", OPEN, "app/admin.py:18",
    flask('@bp.route("/payments/export")\ndef export():\n    return csv_of(Payment.query.all(), ["email", "amount"])\n'),
    flask('@bp.route("/payments/export")\n@admin_required\ndef export():\n    return csv_of(Payment.query.all(), ["email", "amount"])\n'),
    flask('@bp.route("/payments/export")\ndef export():\n    return csv_of(Payment.query.all(), ["email", "amount"])\n', "\n@bp.before_request\ndef only_admins():\n    if not current_user.is_admin:\n        abort(403)\n\n"),
    flask('@bp.route("/login", methods=["POST"])\ndef login():\n    return sign_in(request.form["email"])\n'),
  );
  const laravel = (extra: string, inner = "") => ({
    "routes/web.php": `<?php\nuse Illuminate\\Support\\Facades\\Route;\n\nRoute::get('/products', [ProductController::class, 'index']);\n${extra}Route::group(['prefix' => 'admin', 'middleware' => ['auth', 'role:admin']], function () {\n    Route::get('/users', [Admin\\UserController::class, 'index']);\n    Route::delete('/users/{user}', [Admin\\UserController::class, 'destroy']);\n${inner}});\n`,
    "app/Http/Controllers/Admin/UserController.php": "<?php\nnamespace App\\Http\\Controllers\\Admin;\n\nclass UserController extends Controller\n{\n    public function index()\n    {\n        return view('admin.users', ['users' => User::all()]);\n    }\n\n    public function destroy(User $user)\n    {\n        $user->delete();\n        return back();\n    }\n\n    public function export()\n    {\n        return Excel::download(User::select('email', 'phone')->get(), 'users.xlsx');\n    }\n}\n",
    "app/Http/Controllers/ProductController.php": "<?php\nnamespace App\\Http\\Controllers;\n\nclass ProductController extends Controller\n{\n    public function index()\n    {\n        return view('products', ['products' => Product::all()]);\n    }\n}\n",
  });
  pair("Laravel, outside the group, no sign-in", OPEN, "routes/web.php:5", laravel("Route::get('/admin/users/export', [Admin\\UserController::class, 'export']);\n"), laravel("", "    Route::get('/users/export', [Admin\\UserController::class, 'export']);\n"), laravel("Route::get('/admin/users/export', [Admin\\UserController::class, 'export'])->middleware(['auth', 'role:admin']);\n"));
  pair("Laravel, in the sign-in group only", ANY, "routes/web.php:5", laravel("Route::get('/export/users', [Admin\\UserController::class, 'export'])->middleware('auth');\n"), laravel("Route::get('/export/users', [Admin\\UserController::class, 'export'])->middleware('can:export-users');\n"));
  const rails = (reports: string) => ({
    ...RAILS,
    "app/controllers/admin/base_controller.rb": "class Admin::BaseController < ApplicationController\n  before_action :require_admin\n\n  private\n\n  def require_admin\n    head :forbidden unless current_user.admin?\n  end\nend\n",
    "app/controllers/admin/users_controller.rb": "class Admin::UsersController < Admin::BaseController\n  def index\n    @users = User.all\n  end\nend\n",
    "app/controllers/admin/invoices_controller.rb": "module Admin\n  class InvoicesController < BaseController\n    def index\n      @invoices = Invoice.all\n    end\n  end\nend\n",
    "app/controllers/admin/reports_controller.rb": reports,
  });
  pair(
    "Rails, a controller of the folder with the wrong parent", ANY, "app/controllers/admin/reports_controller.rb:1",
    rails("class Admin::ReportsController < ApplicationController\n  def show\n    send_data User.pluck(:email).to_csv\n  end\nend\n"),
    rails("class Admin::ReportsController < Admin::BaseController\n  def show\n    send_data User.pluck(:email).to_csv\n  end\nend\n"),
    rails("class Admin::ReportsController < ApplicationController\n  before_action :require_admin!\n\n  def show\n    send_data User.pluck(:email).to_csv\n  end\nend\n"),
    rails("class Admin::ReportsController < ApplicationController\n  before_action { head :not_found unless current_user.admin? }\n\n  def show\n    send_data User.pluck(:email).to_csv\n  end\nend\n"),
  );
  const gin = (rest: string) => ({
    "main.go": `package main\n\nfunc main() {\n\tr := gin.Default()\n\tadmin := r.Group("/admin", middleware.Auth(), middleware.AdminOnly())\n\tadmin.GET("/users", handlers.AdminUsers)\n\tadmin.DELETE("/users/:id", handlers.AdminDeleteUser)\n\tr.GET("/products", handlers.Products)\n${rest}\tr.Run()\n}\n`,
    "handlers/admin.go": 'package handlers\n\nfunc AdminUsers(c *gin.Context) {\n\tc.JSON(200, all())\n}\n\nfunc AdminDeleteUser(c *gin.Context) {\n\tdb.Delete(&User{}, c.Param("id"))\n}\n\nfunc AdminExport(c *gin.Context) {\n\trows := db.Raw("SELECT email, phone FROM users")\n\tc.JSON(200, rows)\n}\n\nfunc Products(c *gin.Context) {\n\tc.JSON(200, products())\n}\n',
    "middleware/auth.go": 'package middleware\n\nfunc Auth() gin.HandlerFunc {\n\treturn func(c *gin.Context) { c.AbortWithStatus(401) }\n}\n\nfunc AdminOnly() gin.HandlerFunc {\n\treturn func(c *gin.Context) { c.AbortWithStatus(403) }\n}\n',
  });
  pair("gin, a route outside the group", ANY, "main.go:9", gin('\tr.GET("/admin/users/export", middleware.Auth(), handlers.AdminExport)\n'), gin('\tadmin.GET("/users/export", handlers.AdminExport)\n'), gin('\tr.GET("/admin/users/export", middleware.Auth(), middleware.AdminOnly(), handlers.AdminExport)\n'));
  const spring = (rule: string) => ({
    "src/main/java/shop/config/SecurityConfig.java": javaSecurity(rule),
    "src/main/java/shop/admin/AdminController.java": 'package shop.admin;\n\n@Controller\n@RequestMapping("/admin")\npublic class AdminController {\n    @GetMapping\n    public String home() {\n        return "admin";\n    }\n\n    @GetMapping("/customers/export")\n    public ResponseEntity<String> export() {\n        return csv(customers.findAll());\n    }\n}\n',
  });
  pair("Spring, a rule for the front page only", ANY, "src/main/java/shop/config/SecurityConfig.java:9", spring('            .requestMatchers("/admin").hasRole("ADMIN")\n'), spring('            .requestMatchers("/admin/**").hasRole("ADMIN")\n'), spring('            .requestMatchers("/admin").hasRole("ADMIN")\n            .requestMatchers("/admin/**").hasRole("ADMIN")\n'));
});

// ------------------------------------------------------------------------------------- a form or a body saved whole

const ROLE = "fields-role";
const CREDIT = "fields-credit";

describe("genclass cyber: every field a visitor sends is saved", () => {
  const PROFILE = 'from django.contrib.auth.models import AbstractUser\nfrom django.db import models\n\n\nclass Account(AbstractUser):\n    phone = models.CharField(max_length=30)\n';
  const django = (meta: string, view = "@login_required") => ({ "users/models.py": PROFILE, "users/forms.py": `from django import forms\nfrom .models import Account\n\n\nclass AccountForm(forms.ModelForm):\n    class Meta:\n        model = Account\n${meta}`, "users/views.py": `from django.contrib.auth.decorators import login_required\nfrom .forms import AccountForm\n\n\n${view}\ndef edit(request):\n    form = AccountForm(request.POST or None, instance=request.user)\n    if form.is_valid():\n        form.save()\n    return render(request, "edit.html", {"form": form})\n` });
  pair("Django, __all__ on the account", ROLE, "users/forms.py:8", django('        fields = "__all__"\n'), django('        fields = ["first_name", "phone"]\n'), django('        fields = "__all__"\n', "@staff_member_required"), django('        exclude = ["is_staff", "is_superuser", "groups"]\n'));
  const drf = (meta: string, perms = "IsAuthenticated", action = "UpdateAPIView") => ({ "users/models.py": 'from django.db import models\n\n\nclass Profile(models.Model):\n    user = models.OneToOneField("auth.User", on_delete=models.CASCADE)\n    bio = models.TextField()\n    credits = models.IntegerField(default=0)\n', "users/serializers.py": `from rest_framework import serializers\nfrom .models import Profile\n\n\nclass ProfileSerializer(serializers.ModelSerializer):\n    class Meta:\n        model = Profile\n${meta}`, "users/api.py": `from rest_framework import generics\nfrom .serializers import ProfileSerializer\n\n\nclass ProfileView(generics.${action}):\n    serializer_class = ProfileSerializer\n    permission_classes = [${perms}]\n\n    def get_object(self):\n        return self.request.user.profile\n` });
  pair("Django REST framework, credits in the serializer", CREDIT, "users/serializers.py:8", drf('        fields = "__all__"\n'), drf('        fields = "__all__"\n        read_only_fields = ["credits"]\n'), drf('        fields = ["bio"]\n'), drf('        fields = "__all__"\n', "IsAdminUser"), drf('        fields = "__all__"\n', "IsAuthenticated", "RetrieveAPIView"));
  const flask = (body: string) => ({ "app/models.py": "class User(db.Model):\n    id = db.Column(db.Integer, primary_key=True)\n    email = db.Column(db.String(120))\n    password_hash = db.Column(db.String(200))\n    is_admin = db.Column(db.Boolean, default=False)\n", "app/profile.py": `from flask import request\nfrom flask_login import current_user, login_required\nfrom .models import User\n\n\n@app.route("/profile", methods=["PATCH"])\n@login_required\ndef update_profile():\n${body}    db.session.commit()\n    return "ok"\n` });
  pair(
    "Flask, setattr for each field", ROLE, "app/profile.py:11",
    flask("    data = request.get_json()\n    for key, value in data.items():\n        setattr(current_user, key, value)\n"),
    flask("    data = request.get_json()\n    for key, value in data.items():\n        if key in ALLOWED:\n            setattr(current_user, key, value)\n"),
    flask('    data = request.get_json()\n    current_user.email = data["email"]\n'),
    flask('    data = request.get_json()\n    data.pop("is_admin", None)\n    for key, value in data.items():\n        setattr(current_user, key, value)\n'),
  );
  const fast = (schema: string, route = '@app.post("/register")\ndef register(body: UserCreate, db=Depends(get_db)):') => ({ "app/models.py": "class User(Base):\n    __tablename__ = \"users\"\n    id = Column(Integer, primary_key=True)\n    email = Column(String)\n    hashed_password = Column(String)\n    role = Column(String, default=\"user\")\n", "app/schemas.py": `from pydantic import BaseModel\n\n\nclass UserCreate(BaseModel):\n    email: str\n    password: str\n${schema}`, "app/main.py": `from fastapi import FastAPI, Depends\nfrom .models import User\nfrom .schemas import UserCreate\n\napp = FastAPI()\n\n\n${route}\n    user = User(**body.model_dump())\n    db.add(user)\n    db.commit()\n    return user\n` });
  pair("FastAPI, a schema with the role in it", ROLE, "app/main.py:10", fast('    role: str = "user"\n'), fast(""), fast('    role: str = "user"\n', '@app.post("/admin/users", dependencies=[Depends(require_admin)])\ndef create(body: UserCreate, db=Depends(get_db)):'));

  const laravel = (body: string, fillable = "'name', 'email', 'role'", group = "'auth'") => ({ "app/Models/User.php": PHP_USER(fillable), "routes/web.php": `<?php\nuse Illuminate\\Support\\Facades\\Route;\nRoute::middleware(${group})->group(function () {\n    Route::put('/profile', [ProfileController::class, 'update']);\n});\n`, "app/Http/Controllers/ProfileController.php": `<?php\nnamespace App\\Http\\Controllers;\n\nclass ProfileController extends Controller\n{\n    public function update(Request $request)\n    {\n${body}        return back();\n    }\n}\n` });
  pair(
    "Laravel, update with everything", ROLE, "app/Http/Controllers/ProfileController.php:9",
    laravel("        $user = Auth::user();\n        $user->update($request->all());\n"),
    laravel("        $user = Auth::user();\n        $user->update($request->validated());\n"),
    laravel("        $user = Auth::user();\n        $user->update($request->only(['name', 'email']));\n"),
    laravel("        $user = Auth::user();\n        $user->update($request->all());\n", "'name', 'email'"),
    laravel("        $user = Auth::user();\n        $user->update($request->except(['role', '_token']));\n"),
    laravel("        $user = Auth::user();\n        $user->update($request->all());\n", "'name', 'email', 'role'", "['auth', 'admin']"),
  );
  pair("Laravel, forceFill of a name", ROLE, "app/Http/Controllers/ProfileController.php:10", laravel("        $input = $request->all();\n        $user = $request->user();\n        $user->fill($input)->save();\n".replace("->save()", "")), laravel("        $input = $request->all();\n        $input = $request->validate(['name' => 'required']);\n        $user = $request->user();\n        $user->fill($request->validated());\n"));
  const rails = (permit: string, name = "ProfilesController", file = "profiles") => ({ ...RAILS, [`app/controllers/${file}_controller.rb`]: `class ${name} < ApplicationController\n  def update\n    current_user.update(user_params)\n    redirect_to root_path\n  end\n\n  private\n\n  def user_params\n    params.require(:user).${permit}\n  end\nend\n` });
  pair("Rails, permit!", ROLE, "app/controllers/profiles_controller.rb:10", rails("permit!"), rails("permit(:email)"));
  pair("Rails, the role in permit", ROLE, "app/controllers/profiles_controller.rb:10", rails("permit(:email, :admin)"), rails("permit(:email, :name)"));
  pair("Rails, the credits in permit", CREDIT, "app/controllers/profiles_controller.rb:10", rails("permit(:email, :credits)"), rails("permit(:email)"));
  it("Rails: the staff's own controller may set the role", () => {
    expect(see(rails("permit(:email, :admin)", "Admin::UsersController", "admin/users"))).toEqual({});
  });

  const USER = (more = "") => `package shop.users;\n\n@Entity\n@Data\npublic class User {\n    @Id\n    private Long id;\n    private String email;\n    private String password;\n    ${more}private String role;\n}\n`;
  const spring = (body: string, more = "", params = "@RequestBody User user") => ({ "src/main/java/shop/users/User.java": USER(more), "src/main/java/shop/users/UserRepository.java": "package shop.users;\n\npublic interface UserRepository extends JpaRepository<User, Long> {\n}\n", "src/main/java/shop/users/AccountController.java": `package shop.users;\n\n@RestController\npublic class AccountController {\n    private final UserRepository users;\n\n    @PostMapping("/register")\n    public User register(${params}) {\n${body}    }\n}\n` });
  pair(
    "Spring, the entity as the body", ROLE, "src/main/java/shop/users/AccountController.java:10",
    spring("        user.setPassword(encoder.encode(user.getPassword()));\n        return users.save(user);\n"),
    spring('        user.setRole("USER");\n        return users.save(user);\n'),
    spring("        return users.save(user);\n", "@JsonProperty(access = JsonProperty.Access.READ_ONLY)\n    "),
    spring("        User user = new User();\n        user.setEmail(form.email());\n        return users.save(user);\n", "", "@RequestBody RegisterForm form"),
  );
  pair(
    "Spring, a map copied over the entity", ROLE, "src/main/java/shop/users/AccountController.java:10",
    spring("        User user = users.findById(me.getId()).orElseThrow();\n        new ObjectMapper().updateValue(user, changes);\n        return users.save(user);\n", "", "@AuthenticationPrincipal Me me, @RequestBody Map<String, Object> changes"),
    spring('        User user = users.findById(me.getId()).orElseThrow();\n        user.setEmail((String) changes.get("email"));\n        return users.save(user);\n', "", "@AuthenticationPrincipal Me me, @RequestBody Map<String, Object> changes"),
  );

  const go = (body: string, model = GO_MODEL) => ({ "models/models.go": model, "main.go": 'package main\n\nfunc main() {\n\tr := gin.Default()\n\tr.POST("/register", handlers.Register)\n\tr.Run()\n}\n', "handlers/register.go": `package handlers\n\nfunc Register(c *gin.Context) {\n\tvar user models.User\n${body}}\n` });
  pair(
    "gin, the stored struct as the body", ROLE, "handlers/register.go:5",
    go("\tif err := c.ShouldBindJSON(&user); err != nil {\n\t\treturn\n\t}\n\tdb.DB.Create(&user)\n\tc.JSON(201, user)\n"),
    go("\tif err := c.ShouldBindJSON(&user); err != nil {\n\t\treturn\n\t}\n\tuser.IsAdmin = false\n\tdb.DB.Create(&user)\n"),
    go("\tif err := c.ShouldBindJSON(&user); err != nil {\n\t\treturn\n\t}\n\tdb.DB.Create(&user)\n", GO_MODEL.replace('json:"is_admin"', 'json:"-"')),
    go('\tvar input struct {\n\t\tName string `json:"name"`\n\t}\n\tif err := c.ShouldBindJSON(&input); err != nil {\n\t\treturn\n\t}\n\tuser.Name = input.Name\n\tdb.DB.Create(&user)\n'),
  );
});

// ------------------------------------------------------------------------ the same mistakes and the same checks, in other words

describe("genclass cyber: who and whose, as other projects write it", () => {
  const [R, A, O, F] = [RECORD, ANY, OPEN, ROLE];
  const pyM = `from django.db import models\nfrom django.contrib.auth.models import User\n\nclass Ticket(models.Model):\n    owner = models.ForeignKey(User, on_delete=models.CASCADE)\n    email = models.EmailField()\n    body = models.TextField()\n`;
  const api = (b: string): Files => ({ "t/models.py": pyM, "t/views.py": `from rest_framework.decorators import api_view, permission_classes\nfrom .models import Ticket\n\nclass TicketList(APIView):\n    permission_classes = [IsAuthenticated]\n    def get(self, request):\n        return Response(TicketSerializer(Ticket.objects.filter(owner=request.user), many=True).data)\n\n${b}` });
  const sm = (b: string, crud = ""): Files => ({ "app/models.py": `from sqlmodel import SQLModel, Field\nclass Expense(SQLModel, table=True):\n    id: int | None = Field(default=None, primary_key=True)\n    owner_id: int = Field(foreign_key="user.id")\n    address: str\n`, "app/crud.py": crud, "app/api/items.py": `from fastapi import APIRouter\nfrom app.api.deps import CurrentUser, SessionDep\nrouter = APIRouter(prefix="/items")\n\n@router.get("/")\ndef read_items(session: SessionDep, current_user: CurrentUser):\n    return session.exec(select(Expense).where(Expense.owner_id == current_user.id)).all()\n\n${b}` });
  const lar = (routes: string, ctl: string): Files => ({ "database/migrations/2025_01_01_000000_create_invoices_table.php": `<?php\nreturn new class extends Migration {\n    public function up(): void\n    {\n        Schema::create('invoices', function (Blueprint $table) {\n            $table->id();\n            $table->foreignId('user_id')->constrained();\n            $table->integer('total');\n        });\n        Schema::table('users', function (Blueprint $table) {\n            $table->boolean('is_admin')->default(false);\n        });\n    }\n};\n`, "app/Models/Invoice.php": `<?php\nnamespace App\\Models;\nclass Invoice extends Model\n{\n    protected $guarded = [];\n}\n`, "app/Models/User.php": `<?php\nnamespace App\\Models;\nclass User extends Authenticatable\n{\n    protected $guarded = [];\n}\n`, "routes/api.php": `<?php\nuse Illuminate\\Support\\Facades\\Route;\n${routes}`, "app/Http/Controllers/InvoiceController.php": `<?php\nnamespace App\\Http\\Controllers;\nclass InvoiceController extends Controller\n{\n    public function index(Request $request)\n    {\n        return Invoice::where('user_id', $request->user()->id)->get();\n    }\n\n${ctl}\n}\n` });
  const goS = (h: string, st: string): Files => ({ "db/schema.sql": "CREATE TABLE orders (id BIGSERIAL PRIMARY KEY, customer_id BIGINT NOT NULL, address TEXT);\nCREATE TABLE users (id BIGSERIAL PRIMARY KEY, email TEXT, is_admin BOOLEAN);", "internal/store/orders.go": `package store\n\ntype OrderStore struct{ db *sql.DB }\n\nfunc (s *OrderStore) ListByCustomer(ctx context.Context, customerID int64) ([]Order, error) {\n\trows, err := s.db.QueryContext(ctx, "SELECT id, address FROM orders WHERE customer_id = $1", customerID)\n\treturn scan(rows, err)\n}\n\n${st}`, "internal/store/products.go": `package store\n\ntype ProductStore struct{ db *sql.DB }\n\nfunc (s *ProductStore) GetByID(ctx context.Context, id int64) (*Product, error) {\n\tvar p Product\n\terr := s.db.QueryRowContext(ctx, "SELECT id FROM products WHERE id = $1", id).Scan(&p.ID)\n\treturn &p, err\n}\n`, "internal/api/router.go": `package api\n\nfunc (h *Handler) Router() http.Handler {\n\tr := chi.NewRouter()\n\tr.Group(func(r chi.Router) {\n\t\tr.Use(h.Authenticate)\n\t\tr.Get("/orders", h.listOrders)\n\t\tr.Get("/orders/{id}", h.getOrder)\n\t})\n\treturn r\n}\n\nfunc (h *Handler) Authenticate(next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {\n\t\tclaims, err := h.tokens.Verify(r.Header.Get("Authorization"))\n\t\tif err != nil {\n\t\t\thttp.Error(w, "unauthorized", http.StatusUnauthorized)\n\t\t\treturn\n\t\t}\n\t\tnext.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), userKey, claims.UserID)))\n\t})\n}\n`, "internal/api/orders.go": `package api\n\nfunc (h *Handler) listOrders(w http.ResponseWriter, r *http.Request) {\n\tuserID := userIDFrom(r.Context())\n\torders, err := h.orders.ListByCustomer(r.Context(), userID)\n\trespond(w, orders, err)\n}\n\n${h}` });
  const goGet = `func (h *Handler) getOrder(w http.ResponseWriter, r *http.Request) {\n\tid, err := strconv.ParseInt(chi.URLParam(r, "id"), 10, 64)\n\tif err != nil {\n\t\thttp.Error(w, "bad id", http.StatusBadRequest)\n\t\treturn\n\t}\n\torder, err := h.orders.GetByID(r.Context(), id)\n\trespond(w, order, err)\n}\n`;
  const jv = (ctl: string, svc: string, extra: Files = {}): Files => ({ "src/main/resources/schema.sql": "create table bookings (id bigint primary key, user_id bigint not null, phone varchar(40));", "src/main/java/a/Booking.java": "package a;\n@Entity\npublic class Booking {\n    @Id private Long id;\n    private Long userId;\n    private String phone;\n}\n", "src/main/java/a/BookingRepository.java": "package a;\npublic interface BookingRepository extends JpaRepository<Booking, Long> {\n    List<Booking> findAllByUserId(Long userId);\n}\n", "src/main/java/a/BookingService.java": `package a;\n@Service\npublic class BookingService {\n    private final BookingRepository repo;\n\n    public List<Booking> mine(Long userId) {\n        return repo.findAllByUserId(userId);\n    }\n\n${svc}}\n`, "src/main/java/a/BookingController.java": `package a;\n@RestController\n@RequestMapping("/bookings")\npublic class BookingController {\n    private final BookingService service;\n\n    @GetMapping\n    public List<Booking> mine(Principal principal) {\n        return service.mine(users.idOf(principal.getName()));\n    }\n\n${ctl}}\n`, "src/main/java/a/Sec.java": 'package a;\n@Configuration\npublic class Sec {\n    @Bean SecurityFilterChain c(HttpSecurity http) throws Exception {\n        return http.authorizeHttpRequests(a -> a.requestMatchers("/login").permitAll().anyRequest().authenticated()).build();\n    }\n}\n', ...extra });
  const V: [string, string, Files][] = [
    ["DRF APIView pk", R, api("class TicketDetail(APIView):\n    permission_classes = [IsAuthenticated]\n    def get(self, request, pk):\n        ticket = Ticket.objects.get(pk=pk)\n        return Response(TicketSerializer(ticket).data)\n")],
    ["DRF APIView safe check_object", "", api("class TicketDetail(APIView):\n    permission_classes = [IsAuthenticated]\n    def get(self, request, pk):\n        ticket = Ticket.objects.get(pk=pk)\n        self.check_object_permissions(request, ticket)\n        return Response(TicketSerializer(ticket).data)\n")],
    ["DRF api_view", R, api("@api_view(['GET', 'DELETE'])\n@permission_classes([IsAuthenticated])\ndef ticket(request, id):\n    t = Ticket.objects.filter(id=id).first()\n    return Response(TicketSerializer(t).data)\n")],
    ["DRF generic", R, api("class TicketDetail(generics.RetrieveDestroyAPIView):\n    queryset = Ticket.objects.all()\n    serializer_class = TicketSerializer\n    permission_classes = [permissions.IsAuthenticated]\n")],
    ["DRF own permission class", "", api("class TicketDetail(generics.RetrieveDestroyAPIView):\n    queryset = Ticket.objects.all()\n    serializer_class = TicketSerializer\n    permission_classes = [permissions.IsAuthenticated, IsTicketOwner]\n")],
    ["Django post form", R, { "t/models.py": pyM, "t/views.py": "from django.contrib.auth.decorators import login_required\n@login_required\ndef home(request):\n    return render(request, 'h.html', {'t': request.user.ticket_set.all()})\n\n@login_required\n@require_POST\ndef remove(request):\n    ticket_id = request.POST.get('ticket_id')\n    Ticket.objects.filter(id=ticket_id).delete()\n    return redirect('home')\n" }],
    ["Django aliased owner", "", { "t/models.py": pyM, "t/views.py": "from django.contrib.auth.decorators import login_required\n@login_required\ndef home(request):\n    return render(request, 'h.html', {'t': request.user.ticket_set.all()})\n\n@login_required\ndef show(request, pk):\n    user = request.user\n    ticket = get_object_or_404(Ticket, pk=pk)\n    if not (user.is_staff or ticket.owner == user):\n        raise Http404\n    return render(request, 't.html', {'t': ticket})\n" }],
    ["Django Q filter", "", { "t/models.py": pyM, "t/views.py": "from django.contrib.auth.decorators import login_required\n@login_required\ndef home(request):\n    return render(request, 'h.html', {'t': Ticket.objects.filter(owner=request.user)})\n\n@login_required\ndef show(request, pk):\n    qs = Ticket.objects.filter(owner=request.user)\n    ticket = get_object_or_404(qs, pk=pk)\n    return render(request, 't.html', {'t': ticket})\n" }],
    ["SQLModel get", R, sm('@router.get("/{id}")\ndef read_item(session: SessionDep, current_user: CurrentUser, id: int):\n    item = session.get(Expense, id)\n    if not item:\n        raise HTTPException(status_code=404)\n    return item\n')],
    ["SQLModel superuser check", "", sm('@router.get("/{id}")\ndef read_item(session: SessionDep, current_user: CurrentUser, id: int):\n    item = session.get(Expense, id)\n    if not current_user.is_superuser and (item.owner_id != current_user.id):\n        raise HTTPException(status_code=403)\n    return item\n')],
    ["crud keyword", R, sm('@router.delete("/{item_id}")\ndef remove(item_id: int, session: SessionDep, current_user: CurrentUser):\n    crud.remove_item(session=session, item_id=item_id)\n    return {"ok": True}\n', "def remove_item(*, session, item_id: int):\n    item = session.get(Expense, item_id)\n    session.delete(item)\n    session.commit()\n")],
    ["crud keyword safe", "", sm('@router.delete("/{item_id}")\ndef remove(item_id: int, session: SessionDep, current_user: CurrentUser):\n    crud.remove_item(session=session, item_id=item_id, owner_id=current_user.id)\n    return {"ok": True}\n', "def remove_item(*, session, item_id: int, owner_id: int):\n    item = session.exec(select(Expense).where(Expense.id == item_id, Expense.owner_id == owner_id)).first()\n    session.delete(item)\n    session.commit()\n")],
    ["asyncpg", R, { "schema.sql": "create table invoices (id serial primary key, user_id int not null, total int);", "main.py": 'from fastapi import FastAPI, Depends\napp = FastAPI()\n@app.get("/invoices")\nasync def mine(user=Depends(current_user)):\n    return await db.fetch("SELECT * FROM invoices WHERE user_id = $1", user["id"])\n\n@app.get("/invoices/{invoice_id}")\nasync def one(invoice_id: int, user=Depends(current_user)):\n    row = await db.fetchrow("SELECT * FROM invoices WHERE id = $1", invoice_id)\n    return dict(row)\n' }],
    ["Laravel closure", R, lar("Route::middleware('auth:sanctum')->group(function () {\n    Route::get('/invoices', [InvoiceController::class, 'index']);\n    Route::get('/invoices/{id}', function ($id) {\n        return Invoice::findOrFail($id);\n    });\n});\n", "")],
    ["Laravel apiResource", R, lar("Route::apiResource('invoices', InvoiceController::class)->middleware('auth:sanctum');\n", "    public function destroy(string $id)\n    {\n        Invoice::destroy($id);\n        return response()->noContent();\n    }\n")],
    ["Laravel DB table", R, lar("Route::middleware('auth:sanctum')->get('/invoices/{id}', [InvoiceController::class, 'show']);\n", "    public function show($id)\n    {\n        $invoice = DB::table('invoices')->where('id', $id)->first();\n        return response()->json($invoice);\n    }\n")],
    ["Laravel user->can", "", lar("Route::middleware('auth:sanctum')->get('/invoices/{invoice}', [InvoiceController::class, 'show']);\n", "    public function show(Request $request, Invoice $invoice)\n    {\n        if ($request->user()->cannot('view', $invoice)) {\n            abort(403);\n        }\n        return $invoice;\n    }\n")],
    ["Laravel is()", "", lar("Route::middleware('auth:sanctum')->get('/invoices/{invoice}', [InvoiceController::class, 'show']);\n", "    public function show(Request $request, Invoice $invoice)\n    {\n        abort_if($invoice->user->isNot($request->user()), 404);\n        return $invoice;\n    }\n")],
    ["Laravel guarded empty create", F, { ...lar("Route::post('/register', [RegisterController::class, 'store']);\n", ""), "app/Http/Controllers/RegisterController.php": "<?php\nnamespace App\\Http\\Controllers;\nclass RegisterController extends Controller\n{\n    public function store(Request $request)\n    {\n        $request->validate(['email' => 'required|email']);\n        $user = User::create($request->all());\n        return response()->json($user, 201);\n    }\n}\n" }],
    ["Symfony", R, { "src/Entity/Invoice.php": "<?php\nnamespace App\\Entity;\n#[ORM\\Entity]\nclass Invoice\n{\n    #[ORM\\Id] private ?int $id = null;\n    #[ORM\\ManyToOne] private ?User $owner = null;\n}\n", "src/Controller/InvoiceController.php": "<?php\nnamespace App\\Controller;\n#[IsGranted('ROLE_USER')]\nclass InvoiceController extends AbstractController\n{\n    #[Route('/invoices', name: 'invoices')]\n    public function index(InvoiceRepository $repo): Response\n    {\n        return $this->render('i.html.twig', ['i' => $repo->findBy(['owner' => $this->getUser()])]);\n    }\n\n    #[Route('/invoices/{id}', name: 'invoice')]\n    public function show(Invoice $invoice): Response\n    {\n        return $this->render('s.html.twig', ['i' => $invoice]);\n    }\n}\n" }],
    ["Go chi, two stores", R, goS(goGet, 'func (s *OrderStore) GetByID(ctx context.Context, id int64) (*Order, error) {\n\tvar o Order\n\terr := s.db.QueryRowContext(ctx, `\n\t\tSELECT id, address\n\t\tFROM orders\n\t\tWHERE id = $1`, id).Scan(&o.ID, &o.Address)\n\treturn &o, err\n}\n')],
    ["Go chi, compared", "", goS(goGet.replace("\trespond(w, order", "\tif order.CustomerID != userIDFrom(r.Context()) {\n\t\thttp.NotFound(w, r)\n\t\treturn\n\t}\n\trespond(w, order"), 'func (s *OrderStore) GetByID(ctx context.Context, id int64) (*Order, error) {\n\tvar o Order\n\terr := s.db.QueryRowContext(ctx, "SELECT id FROM orders WHERE id = $1", id).Scan(&o.ID)\n\treturn &o, err\n}\n')],
    ["Go fiber body", F, { "models/user.go": 'package models\n\ntype User struct {\n\tID uint `gorm:"primaryKey" json:"id"`\n\tEmail string `json:"email"`\n\tRole string `json:"role"`\n}\n', "main.go": 'package main\n\nfunc main() {\n\tapp := fiber.New()\n\tapp.Post("/signup", handlers.Signup)\n\tapp.Listen(":3000")\n}\n', "handlers/signup.go": 'package handlers\n\nfunc Signup(c *fiber.Ctx) error {\n\tuser := new(models.User)\n\tif err := c.BodyParser(user); err != nil {\n\t\treturn c.SendStatus(400)\n\t}\n\tdatabase.DB.Create(user)\n\treturn c.JSON(user)\n}\n' }],
    ["Go json decode insert", F, { "main.go": 'package main\n\ntype User struct {\n\tID int64 `json:"id"`\n\tEmail string `json:"email"`\n\tIsAdmin bool `json:"is_admin"`\n}\n\nfunc main() {\n\thttp.HandleFunc("POST /users", createUser)\n\thttp.ListenAndServe(":8080", nil)\n}\n\nfunc createUser(w http.ResponseWriter, r *http.Request) {\n\tvar u User\n\tif err := json.NewDecoder(r.Body).Decode(&u); err != nil {\n\t\thttp.Error(w, "bad", 400)\n\t\treturn\n\t}\n\t_, err := db.Exec("INSERT INTO users (email, is_admin) VALUES ($1, $2)", u.Email, u.IsAdmin)\n\t_ = err\n}\n' }],
    ["Go net/http wrap staff", A, { "main.go": 'package main\n\nfunc main() {\n\tmux := http.NewServeMux()\n\tmux.HandleFunc("GET /admin/users", requireAdmin(listUsers))\n\tmux.HandleFunc("DELETE /admin/users/{id}", requireAdmin(deleteUser))\n\tmux.HandleFunc("GET /admin/export", requireLogin(exportUsers))\n\thttp.ListenAndServe(":8080", mux)\n}\n\nfunc requireAdmin(next http.HandlerFunc) http.HandlerFunc {\n\treturn func(w http.ResponseWriter, r *http.Request) {\n\t\tif !currentUser(r).IsAdmin {\n\t\t\thttp.Error(w, "no", 403)\n\t\t\treturn\n\t\t}\n\t\tnext(w, r)\n\t}\n}\n\nfunc requireLogin(next http.HandlerFunc) http.HandlerFunc {\n\treturn func(w http.ResponseWriter, r *http.Request) {\n\t\tif currentUser(r) == nil {\n\t\t\thttp.Redirect(w, r, "/login", 302)\n\t\t\treturn\n\t\t}\n\t\tnext(w, r)\n\t}\n}\n\nfunc listUsers(w http.ResponseWriter, r *http.Request) {}\nfunc deleteUser(w http.ResponseWriter, r *http.Request) {}\nfunc exportUsers(w http.ResponseWriter, r *http.Request) {\n\trows, _ := db.Query("SELECT email, phone FROM users")\n\twriteCSV(w, rows)\n}\n' }],
    ["gorilla subrouter", O, { "main.go": 'package main\n\nfunc main() {\n\tr := mux.NewRouter()\n\tadmin := r.PathPrefix("/admin").Subrouter()\n\tadmin.Use(AdminOnly)\n\tadmin.HandleFunc("/users", listUsers).Methods("GET")\n\tadmin.HandleFunc("/users/{id}", deleteUser).Methods("DELETE")\n\tr.HandleFunc("/admin/export", exportUsers).Methods("GET")\n\thttp.ListenAndServe(":8080", r)\n}\n\nfunc AdminOnly(next http.Handler) http.Handler {\n\treturn http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {\n\t\tif sessionRole(r) != "admin" {\n\t\t\thttp.Error(w, "no", 403)\n\t\t\treturn\n\t\t}\n\t\tnext.ServeHTTP(w, r)\n\t})\n}\n\nfunc listUsers(w http.ResponseWriter, r *http.Request) {}\nfunc deleteUser(w http.ResponseWriter, r *http.Request) {}\nfunc exportUsers(w http.ResponseWriter, r *http.Request) {\n\trows, _ := db.Query("SELECT email, phone FROM users")\n\twriteCSV(w, rows)\n}\n' }],
    ["FastAPI per route", A, { "app/admin.py": 'from fastapi import APIRouter, Depends\nrouter = APIRouter(prefix="/admin")\n\n@router.get("/users")\ndef users(db=Depends(get_db), admin: User = Depends(get_current_admin)):\n    return db.query(User).all()\n\n@router.post("/users/{user_id}/ban")\ndef ban(user_id: int, db=Depends(get_db), admin: User = Depends(get_current_admin)):\n    db.query(User).filter(User.id == user_id).update({"banned": True})\n\n@router.get("/payments")\ndef payments(db=Depends(get_db), user: User = Depends(get_current_user)):\n    return db.query(Payment).all()\n' }],
    ["Django CBV staff", A, { "shop/backoffice/views.py": "from django.contrib.auth.mixins import LoginRequiredMixin\nfrom .mixins import StaffRequiredMixin\n\nclass OrderList(StaffRequiredMixin, ListView):\n    model = Order\n\nclass RefundView(StaffRequiredMixin, UpdateView):\n    model = Order\n    fields = ['refunded']\n\nclass CustomerList(LoginRequiredMixin, ListView):\n    model = Customer\n    template_name = 'dashboard/customers.html'\n" }],
    ["Spring method", A, jv("", "", { "src/main/java/a/AdminController.java": 'package a;\n@RestController\n@RequestMapping("/admin")\npublic class AdminController {\n    @PreAuthorize("hasRole(\'ADMIN\')")\n    @GetMapping("/users")\n    public List<User> users() {\n        return users.findAll();\n    }\n\n    @PreAuthorize("hasRole(\'ADMIN\')")\n    @DeleteMapping("/users/{id}")\n    public void remove(@PathVariable Long id) {\n        users.deleteById(id);\n    }\n\n    @PostMapping("/users/{id}/refund")\n    public void refund(@PathVariable Long id, @RequestBody PasswordForm form) {\n        users.setPassword(id, form.password());\n    }\n}\n' })],
    ["Spring service def", R, jv('    @GetMapping("/{id}")\n    public Booking one(@PathVariable("id") Long id) {\n        return service.byId(id);\n    }\n', "    public Booking byId(Long id) {\n        return repo.findById(id).orElseThrow(() -> new NotFoundException(id));\n    }\n")],
    ["Spring service PostAuthorize", "", jv('    @GetMapping("/{id}")\n    public Booking one(@PathVariable("id") Long id) {\n        return service.byId(id);\n    }\n', "    @PostAuthorize(\"returnObject.userId == principal.id\")\n    public Booking byId(Long id) {\n        return repo.findById(id).orElseThrow(() -> new NotFoundException(id));\n    }\n")],
    ["Spring jdbc", R, jv('    @GetMapping("/{id}")\n    public Booking one(@PathVariable long id) {\n        return jdbc.queryForObject("select * from bookings where id = ?", mapper, id);\n    }\n', "")],
    ["Spring ModelAttribute", F, jv("", "", { "src/main/java/a/User.java": "package a;\n@Entity\npublic class User {\n    @Id private Long id;\n    private String email;\n    private String password;\n    private boolean admin;\n    public void setAdmin(boolean admin) { this.admin = admin; }\n}\n", "src/main/java/a/UserRepository.java": "package a;\npublic interface UserRepository extends JpaRepository<User, Long> {}\n", "src/main/java/a/SignupController.java": 'package a;\n@Controller\npublic class SignupController {\n    private final UserRepository userRepository;\n    @PostMapping("/signup")\n    public String signup(@ModelAttribute User user) {\n        userRepository.save(user);\n        return "redirect:/";\n    }\n}\n' })],
    ["Rails where first", R, { "db/schema.rb": 'ActiveRecord::Schema.define do\n  create_table "bookings" do |t|\n    t.references :user\n    t.string "phone"\n  end\nend\n', "app/models/booking.rb": "class Booking < ApplicationRecord\n  belongs_to :user\nend\n", "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\nend\n", "app/controllers/bookings_controller.rb": "class BookingsController < ApplicationController\n  before_action :authenticate_user!\n\n  def index\n    @bookings = Booking.where(user: current_user)\n  end\n\n  def destroy\n    booking = Booking.find_by(id: params[:id])\n    booking.destroy\n    redirect_to bookings_path\n  end\nend\n" }],
    ["Rails unsafe_h", F, { "db/schema.rb": 'ActiveRecord::Schema.define do\n  create_table "users" do |t|\n    t.string "email"\n    t.string "role"\n  end\nend\n', "app/models/user.rb": "class User < ApplicationRecord\nend\n", "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\nend\n", "app/controllers/users_controller.rb": "class UsersController < ApplicationController\n  def create\n    @user = User.new(params[:user].to_unsafe_h)\n    @user.save!\n  end\nend\n" }],
    ["Rails only list", A, { "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\n  before_action :authenticate_user!\nend\n", "app/controllers/admin/orders_controller.rb": "class Admin::OrdersController < ApplicationController\n  before_action :require_admin, only: [:index, :refund]\n\n  def index\n    @orders = Order.all\n  end\n\n  def refund\n    Order.find(params[:id]).refund!\n  end\n\n  def export\n    send_data Order.pluck(:email, :total).to_csv\n  end\n\n  private\n\n  def require_admin\n    redirect_to root_path unless current_user.admin?\n  end\nend\n" }],
    ["Django generated form", F, { "u/models.py": "from django.contrib.auth.models import AbstractUser\nclass User(AbstractUser):\n    phone = models.CharField(max_length=20)\n", "u/views.py": "class ProfileUpdate(LoginRequiredMixin, UpdateView):\n    model = User\n    fields = '__all__'\n    def get_object(self):\n        return self.request.user\n" }],
    ["Django modelform_factory safe", "", { "u/models.py": "from django.contrib.auth.models import AbstractUser\nclass User(AbstractUser):\n    phone = models.CharField(max_length=20)\n", "u/views.py": "class ProfileUpdate(LoginRequiredMixin, UpdateView):\n    model = User\n    fields = ['first_name', 'phone']\n    def get_object(self):\n        return self.request.user\n" }],
    ["SQLModel role in update", F, { "app/models.py": "from sqlmodel import SQLModel, Field\nclass UserBase(SQLModel):\n    email: str\n    is_superuser: bool = False\nclass UserUpdate(UserBase):\n    password: str | None = None\nclass User(UserBase, table=True):\n    id: int = Field(primary_key=True)\n    hashed_password: str\n", "app/users.py": '@router.patch("/me")\ndef update_me(*, session: SessionDep, body: UserUpdate, current_user: CurrentUser):\n    data = body.model_dump(exclude_unset=True)\n    for key, value in data.items():\n        setattr(current_user, key, value)\n    session.add(current_user)\n    session.commit()\n    return current_user\n' }],
    ["PHP extract role", F, { "schema.sql": "CREATE TABLE users (id INT, email VARCHAR(90), role VARCHAR(20), password VARCHAR(90));", "profile.php": "<?php\nsession_start();\nrequire 'db.php';\nif (!isset($_SESSION['user_id'])) exit;\n$sets = [];\nforeach ($_POST as $key => $value) {\n    $sets[] = \"$key = \" . $pdo->quote($value);\n}\n$pdo->exec('UPDATE users SET ' . implode(', ', $sets) . ' WHERE id = ' . $_SESSION['user_id']);\n" }],
    // checks written in less usual ways, and a few more holes
    ["FormRequest decides", "", { ...lar("Route::middleware('auth:sanctum')->put('/invoices/{id}', [InvoiceController::class, 'update']);\n", "    public function update(UpdateInvoiceRequest $request, $id)\n    {\n        $invoice = Invoice::findOrFail($id);\n        $invoice->update($request->validated());\n        return $invoice;\n    }\n"), "app/Http/Requests/UpdateInvoiceRequest.php": "<?php\nclass UpdateInvoiceRequest extends FormRequest\n{\n    public function authorize(): bool\n    {\n        return Invoice::where('id', $this->route('id'))->where('user_id', $this->user()->id)->exists();\n    }\n}\n" }],
    ["FormRequest open", R, { ...lar("Route::middleware('auth:sanctum')->put('/invoices/{id}', [InvoiceController::class, 'update']);\n", "    public function update(UpdateInvoiceRequest $request, $id)\n    {\n        $invoice = Invoice::findOrFail($id);\n        $invoice->update($request->validated());\n        return $invoice;\n    }\n"), "app/Http/Requests/UpdateInvoiceRequest.php": "<?php\nclass UpdateInvoiceRequest extends FormRequest\n{\n    public function authorize(): bool\n    {\n        return true;\n    }\n}\n" }],
    ["Laravel trait scope", "", { ...lar("Route::middleware('auth:sanctum')->get('/invoices/{invoice}', [InvoiceController::class, 'show']);\n", "    public function show(Invoice $invoice)\n    {\n        return $invoice;\n    }\n"), "app/Models/Invoice.php": "<?php\nnamespace App\\Models;\nclass Invoice extends Model\n{\n    protected static function booted(): void\n    {\n        static::addGlobalScope(new OwnedByUser);\n    }\n}\n" }],
    ["Lombok service", R, jv('    @GetMapping("/{id}")\n    public Booking one(@PathVariable Long id) {\n        return service.byId(id);\n    }\n', "    public Booking byId(Long id) {\n        return repo.findById(id).orElseThrow();\n    }\n", {})],
    ["Spring current user bean", "", jv('    @GetMapping("/{id}")\n    public Booking one(@PathVariable Long id) {\n        return service.byId(id);\n    }\n', "    public Booking byId(Long id) {\n        Booking b = repo.findById(id).orElseThrow();\n        if (!Objects.equals(b.getUserId(), currentUser.getId())) throw new NotFoundException(id);\n        return b;\n    }\n")],
    ["Spring guard helper", "", jv('    @GetMapping("/{id}")\n    public Booking one(@PathVariable Long id, Principal principal) {\n        Booking b = repo.findById(id).orElseThrow();\n        guard.check(b, principal);\n        return b;\n    }\n', "")],
    ["Go middleware loads it", "", (() => { const f = goS(goGet, 'func (s *OrderStore) GetByID(ctx context.Context, id int64) (*Order, error) {\n\tvar o Order\n\terr := s.db.QueryRowContext(ctx, "SELECT id FROM orders WHERE id = $1", id).Scan(&o.ID)\n\treturn &o, err\n}\n'); f["internal/api/router.go"] = f["internal/api/router.go"].replace('r.Get("/orders/{id}", h.getOrder)', 'r.With(h.ownsOrder).Get("/orders/{id}", h.getOrder)'); return f; })()],
    ["Go currentUser", "", { "schema.sql": "create table notes (id bigint primary key, user_id bigint not null, body text);\ncreate table orders (id bigint primary key, user_id bigint not null);", "main.go": 'package main\n\nfunc main() {\n\thttp.HandleFunc("GET /orders", requireUser(list))\n\thttp.HandleFunc("GET /orders/{id}", requireUser(one))\n}\n\nfunc list(w http.ResponseWriter, r *http.Request) {\n\trows, _ := db.Query("SELECT id FROM orders WHERE user_id = ?", currentUser(r).ID)\n\twrite(w, rows)\n}\n\nfunc one(w http.ResponseWriter, r *http.Request) {\n\tvar o Order\n\tdb.QueryRow("SELECT id, user_id FROM orders WHERE id = ?", r.PathValue("id")).Scan(&o.ID, &o.UserID)\n\tif o.UserID != currentUser(r).ID {\n\t\thttp.NotFound(w, r)\n\t\treturn\n\t}\n\twrite(w, o)\n}\n' }],
    ["Go currentUser hole", R, { "schema.sql": "create table orders (id bigint primary key, user_id bigint not null);", "main.go": 'package main\n\nfunc main() {\n\thttp.HandleFunc("GET /orders", requireUser(list))\n\thttp.HandleFunc("GET /orders/{id}", requireUser(one))\n}\n\nfunc list(w http.ResponseWriter, r *http.Request) {\n\trows, _ := db.Query("SELECT id FROM orders WHERE user_id = ?", currentUser(r).ID)\n\twrite(w, rows)\n}\n\nfunc one(w http.ResponseWriter, r *http.Request) {\n\tvar o Order\n\tdb.QueryRow("SELECT id, user_id FROM orders WHERE id = ?", r.PathValue("id")).Scan(&o.ID, &o.UserID)\n\twrite(w, o)\n}\n' }],
    ["FastAPI middleware", "", { "app/main.py": 'from fastapi import FastAPI, Depends\nfrom app import users, reports\napp = FastAPI()\n\n@app.middleware("http")\nasync def gate(request, call_next):\n    if request.url.path.startswith("/admin") and not is_admin(request):\n        return Response(status_code=403)\n    return await call_next(request)\n\napp.include_router(users.router, prefix="/admin/users", dependencies=[Depends(require_admin)])\napp.include_router(reports.router, prefix="/admin/reports")\n', "app/users.py": 'router = APIRouter()\n@router.get("")\ndef users(db=Depends(get_db)):\n    return db.query(User).all()\n', "app/reports.py": 'router = APIRouter()\n@router.get("")\ndef reports(db=Depends(get_db)):\n    return db.query(User.email).all()\n' }],
    ["Rails policy_scope", "", { "db/schema.rb": 'ActiveRecord::Schema.define do\n  create_table "bookings" do |t|\n    t.references :user\n  end\nend\n', "app/models/booking.rb": "class Booking < ApplicationRecord\n  belongs_to :user\nend\n", "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\n  before_action :authenticate_user!\nend\n", "app/controllers/bookings_controller.rb": "class BookingsController < ApplicationController\n  def index\n    @bookings = current_user.bookings\n  end\n\n  def show\n    @booking = policy_scope(Booking).find(params[:id])\n  end\nend\n" }],
    ["Devise keys", F, { "db/schema.rb": 'ActiveRecord::Schema.define do\n  create_table "users" do |t|\n    t.string "email"\n    t.string "encrypted_password"\n    t.string "role"\n  end\nend\n', "app/models/user.rb": "class User < ApplicationRecord\n  devise :database_authenticatable\n  enum :role, { member: 0, admin: 1 }\nend\n", "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\n  before_action :configure_permitted_parameters, if: :devise_controller?\n\n  protected\n\n  def configure_permitted_parameters\n    devise_parameter_sanitizer.permit(:sign_up, keys: [:name, :role])\n  end\nend\n" }],
    ["Devise buyer or seller", "", { "db/schema.rb": 'ActiveRecord::Schema.define do\n  create_table "users" do |t|\n    t.string "email"\n    t.string "encrypted_password"\n    t.string "role"\n  end\nend\n', "app/models/user.rb": "class User < ApplicationRecord\n  devise :database_authenticatable\n  enum :role, { buyer: 0, seller: 1 }\nend\n", "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\n  before_action :configure_permitted_parameters, if: :devise_controller?\n\n  protected\n\n  def configure_permitted_parameters\n    devise_parameter_sanitizer.permit(:sign_up, keys: [:name, :role])\n  end\nend\n" }],
    ["FastAPI crud create", F, { "app/models.py": "from sqlmodel import SQLModel, Field\nclass UserBase(SQLModel):\n    email: str\n    is_superuser: bool = False\nclass UserCreate(UserBase):\n    password: str\nclass User(UserBase, table=True):\n    id: int = Field(primary_key=True)\n    hashed_password: str\n", "app/crud.py": 'def create_user(*, session: Session, user_create: UserCreate) -> User:\n    db_obj = User.model_validate(user_create, update={"hashed_password": hash_password(user_create.password)})\n    session.add(db_obj)\n    session.commit()\n    return db_obj\n', "app/users.py": 'router = APIRouter()\n@router.post("/signup")\ndef register(session: SessionDep, user_in: UserCreate):\n    return crud.create_user(session=session, user_create=user_in)\n' }],
    ["FastAPI crud create, own schema", "", { "app/models.py": "from sqlmodel import SQLModel, Field\nclass UserBase(SQLModel):\n    email: str\n    is_superuser: bool = False\nclass UserCreate(UserBase):\n    password: str\nclass UserRegister(SQLModel):\n    email: str\n    password: str\nclass User(UserBase, table=True):\n    id: int = Field(primary_key=True)\n    hashed_password: str\n", "app/crud.py": 'def create_user(*, session: Session, user_create: UserCreate) -> User:\n    db_obj = User.model_validate(user_create, update={"hashed_password": hash_password(user_create.password)})\n    session.add(db_obj)\n    return db_obj\n', "app/users.py": 'router = APIRouter()\n@router.post("/signup")\ndef register(session: SessionDep, user_in: UserRegister):\n    user_create = UserCreate.model_validate(user_in)\n    return crud.create_user(session=session, user_create=user_create)\n\n@router.post("/", dependencies=[Depends(get_current_active_superuser)])\ndef create(session: SessionDep, user_in: UserCreate):\n    return crud.create_user(session=session, user_create=user_in)\n' }],
    ["Pydantic Literal", "", { "app/models.py": "class User(Base):\n    __tablename__ = 'users'\n    id = Column(Integer, primary_key=True)\n    role = Column(String)\n    hashed_password = Column(String)\n", "app/main.py": 'class SignUp(BaseModel):\n    email: str\n    role: Literal["buyer", "seller"]\n\n@app.post("/signup")\ndef signup(body: SignUp, db=Depends(get_db)):\n    user = User(**body.model_dump())\n    db.add(user)\n' }],
    ["Spring Json ignore", "", jv("", "", { "src/main/java/a/User.java": "package a;\n@Entity\n@Data\n@JsonIgnoreProperties(value = {\"admin\"}, allowGetters = true)\npublic class User {\n    @Id private Long id;\n    private String email;\n    private boolean admin;\n}\n", "src/main/java/a/UserRepository.java": "package a;\npublic interface UserRepository extends JpaRepository<User, Long> {}\n", "src/main/java/a/SignupController.java": 'package a;\n@RestController\npublic class SignupController {\n    private final UserRepository userRepository;\n    @PostMapping("/signup")\n    public User signup(@RequestBody User user) {\n        return userRepository.save(user);\n    }\n}\n' })],
    ["CRM: anybody of the office", "", { "crm/models.py": "from django.db import models\nclass Contact(models.Model):\n    owner = models.ForeignKey('auth.User', on_delete=models.CASCADE)\n    phone = models.CharField(max_length=20)\n", "crm/views.py": "from django.contrib.auth.decorators import login_required\n@login_required\ndef contacts(request):\n    return render(request, 'c.html', {'c': Contact.objects.all()})\n@login_required\ndef contact(request, pk):\n    return render(request, 'd.html', {'c': get_object_or_404(Contact, pk=pk)})\n" }],
    ["CRM with a filter for mine", "", { "crm/models.py": "from django.db import models\nclass Contact(models.Model):\n    owner = models.ForeignKey('auth.User', on_delete=models.CASCADE)\n    phone = models.CharField(max_length=20)\n", "crm/views.py": "from django.contrib.auth.decorators import login_required\n@login_required\ndef contacts(request):\n    qs = Contact.objects.all()\n    if request.GET.get('mine'):\n        qs = qs.filter(owner=request.user)\n    return render(request, 'c.html', {'c': qs})\n@login_required\ndef contact(request, pk):\n    return render(request, 'd.html', {'c': get_object_or_404(Contact, pk=pk)})\n@login_required\ndef my_contacts(request):\n    return render(request, 'c.html', {'c': Contact.objects.filter(owner=request.user)})\n" }],
    ["Rails office", "", { "db/schema.rb": 'ActiveRecord::Schema.define do\n  create_table "contacts" do |t|\n    t.references :user\n    t.string "phone"\n  end\nend\n', "app/models/contact.rb": "class Contact < ApplicationRecord\n  belongs_to :user\nend\n", "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\n  before_action :authenticate_user!\nend\n", "app/controllers/contacts_controller.rb": "class ContactsController < ApplicationController\n  before_action :set_contact, only: [:show]\n  def index\n    @contacts = Contact.order(:name)\n  end\n  def show\n  end\n  def create\n    @contact = current_user.contacts.create!(contact_params)\n  end\n  private\n  def set_contact\n    @contact = Contact.find(params[:id])\n  end\nend\n" }],
    ["Laravel office", "", (() => { const f = lar("Route::apiResource('invoices', InvoiceController::class)->middleware('auth:sanctum');\n", "    public function show($id)\n    {\n        return Invoice::findOrFail($id);\n    }\n"); f["app/Http/Controllers/InvoiceController.php"] = f["app/Http/Controllers/InvoiceController.php"].replace("return Invoice::where('user_id', $request->user()->id)->get();", "return Invoice::with('user')->latest()->paginate(20);"); f["app/Http/Controllers/MineController.php"] = "<?php\nclass MineController extends Controller\n{\n    public function index(Request $request)\n    {\n        return Invoice::where('user_id', $request->user()->id)->get();\n    }\n}\n"; return f; })()],
    ["Django all then mine", R, { "t/models.py": pyM, "t/views.py": "from django.contrib.auth.decorators import login_required\n@login_required\ndef home(request):\n    qs = Ticket.objects.all()\n    qs = qs.filter(owner=request.user)\n    return render(request, 'h.html', {'t': qs})\n\n@login_required\ndef mine(request):\n    return render(request, 'h.html', {'t': Ticket.objects.filter(owner=request.user)})\n\n@login_required\ndef show(request, pk):\n    return render(request, 's.html', {'t': get_object_or_404(Ticket, pk=pk)})\n" }],
  ];
  it.each(V)("%s", (_name, rule, files) => {
    const got = see(files);
    expect(Object.keys(got)).toEqual(rule ? [rule] : []);
    if (rule) expect(got[rule]).toHaveLength(1);
  });
});

describe("genclass cyber: the rules of who and whose", () => {
  it("say what a stranger can do and what to write", () => {
    for (const r of Object.values(whose.RULES) as { title: string; score: number; cwe: string[]; why: string; fix: string }[]) {
      expect(r.score).toBeGreaterThanOrEqual(60);
      expect(`${r.title}${r.why}${r.fix}`).not.toMatch(/[\u2013\u2014!]/);
      expect(r.cwe.every((c) => /^CWE-\d+$/.test(c))).toBe(true);
    }
  });
  it("read a long file of one repeated piece in time", () => {
    for (const [ext, piece] of [["py", "def a(request, pk):\n"], ["py", "@x("], ["php", "Route::get('/a', ["], ["rb", "def a\n"], ["go", "r.Group(func(r) {"], ["java", "@A("], ["kt", "fun a("], ["py", '\\"'], ["php", "$a->b("], ["go", "a := "], ["java", "a b(c) { "], ["rb", "class A\n"], ["py", "class A(B):\n x = models.F("]] as const) {
      const t = process.cpuUsage();
      see({ [`app/routes/a.${ext}`]: piece.repeat(Math.ceil(500_000 / piece.length)) });
      expect(process.cpuUsage(t).user / 1e6, `${ext} ${piece}`).toBeLessThan(1.5);
    }
  });
});

// ------------------------------------------------------------------------------- what a second reader found missing

const DJ_INVOICE = `from django.conf import settings
from django.db import models


class Invoice(models.Model):
    customer = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name="invoices")
    total = models.DecimalField(max_digits=8, decimal_places=2)
`;
const djInvoiceViews = (bases: string, extra = "") => `from django.contrib.auth.mixins import LoginRequiredMixin
from django.views.generic import DetailView, ListView

from core.access import Theirs
from .models import Invoice


class InvoiceList(LoginRequiredMixin, ListView):
    def get_queryset(self):
        return Invoice.objects.filter(customer=self.request.user)


class InvoiceDetail(${bases}):
    model = Invoice
${extra}`;
const THEIRS = `from django.core.exceptions import PermissionDenied


class Theirs:
    def get_object(self, queryset=None):
        obj = super().get_object(queryset)
        if obj.customer != self.request.user:
            raise PermissionDenied
        return obj
`;

const LARAVEL = { "composer.json": `{"require":{"laravel/framework":"^11.0"}}` };
const ORDER_MODEL = (inside = "") => `<?php
namespace App\\Models;

use Illuminate\\Database\\Eloquent\\Model;

class Order extends Model
{${inside}
    protected $fillable = ['status', 'address'];

    public function user()
    {
        return $this->belongsTo(User::class);
    }
}
`;
const ORDER_CONTROLLER = `<?php
namespace App\\Http\\Controllers;

use App\\Models\\Order;

class OrderController extends Controller
{
    public function index()
    {
        return auth()->user()->orders()->latest()->get();
    }

    public function show(int $id)
    {
        return Order::findOrFail($id);
    }

    public function destroy(Order $order)
    {
        $order->delete();

        return response()->noContent();
    }
}
`;
const ORDER_ROUTES = `<?php
use App\\Http\\Controllers\\OrderController;
use Illuminate\\Support\\Facades\\Route;

Route::middleware('auth:sanctum')->group(function () {
    Route::get('orders', [OrderController::class, 'index']);
    Route::get('orders/{id}', [OrderController::class, 'show']);
    Route::delete('orders/{order}', [OrderController::class, 'destroy']);
});
`;
const adminController = (name: string, guard: string, base = "Controller") => `<?php
namespace App\\Http\\Controllers\\Admin;

use App\\Http\\Controllers\\Controller;

class ${name}Controller extends ${base}
{
${guard}
    public function index()
    {
        return view('admin.list', ['rows' => \\App\\Models\\${name}::paginate(50)]);
    }

    public function update(int $id)
    {
        \\App\\Models\\${name}::findOrFail($id)->update(['status' => 'approved']);

        return back();
    }
}
`;
const made = (list: string) => `    public function __construct()
    {
        $this->middleware(${list});
    }
`;
const ADMIN_ROUTES = `<?php
use App\\Http\\Controllers\\Admin;
use Illuminate\\Support\\Facades\\Route;

Route::prefix('admin')->group(function () {
    Route::get('users', [Admin\\UserController::class, 'index']);
    Route::put('users/{id}', [Admin\\UserController::class, 'update']);
    Route::get('coupons', [Admin\\CouponController::class, 'index']);
    Route::put('coupons/{id}', [Admin\\CouponController::class, 'update']);
    Route::put('payouts/{id}', [Admin\\PayoutController::class, 'update']);
});
`;

const FLASK_MODELS = `from flask_sqlalchemy import SQLAlchemy

db = SQLAlchemy()


class User(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    email = db.Column(db.String(200))
    password_hash = db.Column(db.String(200))
    is_admin = db.Column(db.Boolean, default=False)


class Invoice(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    user_id = db.Column(db.Integer, db.ForeignKey("user.id"))
    total = db.Column(db.Integer)


class Lead(db.Model):
    id = db.Column(db.Integer, primary_key=True)
    owner_id = db.Column(db.Integer, db.ForeignKey("user.id"))
    email = db.Column(db.String(200))
    status = db.Column(db.String(20))
`;
const flaskAdmin = (reset: string) => `from flask import Blueprint, abort, redirect, render_template, request
from flask_login import current_user, login_required

from .guards import only_admins
from .models import User, db

bp = Blueprint("admin", __name__, url_prefix="/admin")


@bp.route("/users")
@login_required
def users():
    if not current_user.is_admin:
        abort(403)
    return render_template("users.html", users=User.query.all())


@bp.route("/users/<int:user_id>/delete", methods=["POST"])
@login_required
def delete_user(user_id):
    if not current_user.is_admin:
        abort(403)
    db.session.delete(User.query.get_or_404(user_id))
    db.session.commit()
    return redirect("/admin/users")


@bp.route("/users/<int:user_id>/password", methods=["POST"])
@login_required
def reset_password(user_id):
${reset}    User.query.get_or_404(user_id).set_password(request.form["password"])
    db.session.commit()
    return redirect("/admin/users")
`;
const flaskInvoices = (head: string) => `from flask import Blueprint, jsonify
from flask_login import current_user, login_required

from .guards import authorize_invoice, invoice_reader
from .models import Invoice

bp = Blueprint("invoices", __name__, url_prefix="/invoices")


@bp.route("/")
@login_required
def mine():
    return jsonify([i.total for i in Invoice.query.filter_by(user_id=current_user.id)])


@bp.route("/<int:invoice_id>")
@login_required
${head}def show(invoice_id):
    return jsonify(Invoice.query.get_or_404(invoice_id).total)
`;

describe("genclass cyber: checks kept in another place", () => {
  pair(
    "a class view with a base of the project's own", RECORD, "billing/views.py:14",
    { "billing/models.py": DJ_INVOICE, "billing/views.py": djInvoiceViews("LoginRequiredMixin, DetailView"), "core/access.py": THEIRS },
    { "billing/views.py": djInvoiceViews("LoginRequiredMixin, Theirs, DetailView") },
    { "billing/views.py": djInvoiceViews("Theirs, LoginRequiredMixin, DetailView") },
    { "billing/models.py": `${DJ_INVOICE}\n    objects = MineManager()\n\n\nclass MineManager(models.Manager):\n    def get_queryset(self):\n        return super().get_queryset().filter(customer=current())\n` },
  );
  pair(
    "a model whose trait or provider narrows it", RECORD, "app/Http/Controllers/OrderController.php:15",
    { ...LARAVEL, "app/Models/Order.php": ORDER_MODEL(), "routes/api.php": ORDER_ROUTES, "app/Http/Controllers/OrderController.php": ORDER_CONTROLLER.replace("$order->delete();", "$this->authorize('delete', $order);\n        $order->delete();") },
    { "app/Models/Order.php": ORDER_MODEL("\n    use Mine;\n"), "app/Models/Concerns/Mine.php": `<?php\nnamespace App\\Models\\Concerns;\n\ntrait Mine\n{\n    protected static function bootMine(): void\n    {\n        static::addGlobalScope('mine', fn ($q) => $q->where('user_id', auth()->id()));\n    }\n}\n` },
    { "app/Providers/AppServiceProvider.php": `<?php\nnamespace App\\Providers;\n\nclass AppServiceProvider extends ServiceProvider\n{\n    public function boot(): void\n    {\n        Order::addGlobalScope(new OwnerScope());\n    }\n}\n` },
  );
  pair(
    "a record Laravel finds for the signed-in person", RECORD, "app/Http/Controllers/OrderController.php:18",
    { ...LARAVEL, "app/Models/Order.php": ORDER_MODEL(), "routes/api.php": ORDER_ROUTES, "app/Http/Controllers/OrderController.php": ORDER_CONTROLLER.replace("Order::findOrFail($id)", "auth()->user()->orders()->findOrFail($id)") },
    { "app/Providers/RouteServiceProvider.php": `<?php\nnamespace App\\Providers;\n\nclass RouteServiceProvider extends ServiceProvider\n{\n    public function boot(): void\n    {\n        Route::bind('order', fn ($id) => auth()->user()->orders()->findOrFail($id));\n    }\n}\n` },
    { "app/Models/Order.php": ORDER_MODEL("\n    public function resolveRouteBinding($value, $field = null)\n    {\n        return $this->where('user_id', auth()->id())->findOrFail($value);\n    }\n") },
  );
  pair(
    "a decorator that is handed the record's id", RECORD, "app/invoices.py:19",
    { "app/models.py": FLASK_MODELS, "app/invoices.py": flaskInvoices("") },
    { "app/invoices.py": flaskInvoices("@authorize_invoice\n") },
    { "app/invoices.py": flaskInvoices("@login_and_invoice\n"), "app/guards.py": `from functools import wraps\n\n\ndef login_and_invoice(f):\n    @wraps(f)\n    def inner(*args, **kwargs):\n        load(kwargs["invoice_id"], session["user_id"])\n        return f(*args, **kwargs)\n    return inner\n` },
  );
  it("a pool every signed-in colleague works from is theirs together", () => {
    const leads = (list: string) => `from flask import Blueprint, jsonify, request
from flask_login import current_user, login_required

from .models import Lead, db

bp = Blueprint("leads", __name__, url_prefix="/leads")


@bp.route("/mine")
@login_required
def mine():
    return jsonify([x.email for x in Lead.query.filter_by(owner_id=current_user.id)])


${list}@bp.route("/<int:lead_id>/close", methods=["POST"])
@login_required
def close(lead_id):
    lead = Lead.query.get_or_404(lead_id)
    lead.status = "closed"
    db.session.commit()
    return "", 204
`;
    expect(see({ "app/models.py": FLASK_MODELS, "app/leads.py": leads("") })).toEqual({ [RECORD]: ["app/leads.py:18"] });
    expect(see({ "app/models.py": FLASK_MODELS, "app/leads.py": leads(`@bp.route("/open")\n@login_required\ndef open_leads():\n    return jsonify([x.email for x in Lead.query.filter_by(status="open").all()])\n\n\n`) })).toEqual({});
  });
});

describe("genclass cyber: staff checks in the handler, the constructor or the parent", () => {
  pair(
    "Flask, the check inside each view", "staff-route-any-user", "app/admin.py:30",
    { "app/models.py": FLASK_MODELS, "app/admin.py": flaskAdmin("") },
    { "app/admin.py": flaskAdmin("    if not current_user.is_admin:\n        abort(403)\n") },
    { "app/admin.py": flaskAdmin("    only_admins()\n") },
  );
  const three = (payout: string) => ({
    "app/Http/Controllers/Admin/UserController.php": adminController("User", made("['auth', 'admin']")),
    "app/Http/Controllers/Admin/CouponController.php": adminController("Coupon", made("['auth', 'admin']")),
    "app/Http/Controllers/Admin/PayoutController.php": payout,
  });
  pair(
    "Laravel, middleware in the constructor", "staff-route-any-user", "routes/web.php:10",
    { ...LARAVEL, "routes/web.php": ADMIN_ROUTES, ...three(adminController("Payout", made("'auth'"))) },
    three(adminController("Payout", made("['auth', 'admin']"))),
    three(adminController("Payout", `    public static function middleware(): array\n    {\n        return ['auth', new Middleware('admin', only: ['update'])];\n    }\n`)),
    { ...three(adminController("Payout", "", "AdminController")), "app/Http/Controllers/Admin/AdminController.php": `<?php\nnamespace App\\Http\\Controllers\\Admin;\n\nabstract class AdminController extends Controller\n{\n    public function __construct()\n    {\n        $this->middleware(['auth', 'admin']);\n    }\n}\n` },
    three(adminController("Payout", made("function ($request, $next) {\n            abort_unless($request->user()->is_admin, 403);\n\n            return $next($request);\n        }"))),
  );
  it("a form for everybody next to the staff's own list of what it sent", () => {
    expect(see({
      "app/models.py": FLASK_MODELS,
      "app/messages.py": `from flask import Blueprint, request, jsonify

from .guards import admin_required
from .models import Lead, db

bp = Blueprint("messages", __name__)


@bp.route("/contact", methods=["POST"])
def contact():
    db.session.add(Lead(email=request.json["email"]))
    db.session.commit()
    return "", 201


@bp.route("/admin/messages")
@admin_required
def messages():
    return jsonify([x.email for x in Lead.query.all()])


@bp.route("/admin/messages/<int:lead_id>", methods=["DELETE"])
@admin_required
def remove(lead_id):
    db.session.delete(Lead.query.get_or_404(lead_id))
    db.session.commit()
    return "", 204
`,
    })).toEqual({});
    expect(see({
      ...LARAVEL,
      "routes/web.php": `<?php
use App\\Http\\Controllers\\ContactController;
use Illuminate\\Support\\Facades\\Route;

Route::post('/contact', [ContactController::class, 'store']);
Route::middleware(['auth', 'admin'])->prefix('admin')->group(function () {
    Route::get('/contacts', [ContactController::class, 'index']);
    Route::get('/contacts/{contact}', [ContactController::class, 'show']);
    Route::delete('/contacts/{contact}', [ContactController::class, 'destroy']);
});
`,
      "app/Http/Controllers/ContactController.php": `<?php
namespace App\\Http\\Controllers;

use App\\Models\\Contact;
use Illuminate\\Http\\Request;

class ContactController extends Controller
{
    public function store(Request $request)
    {
        Contact::create($request->validate(['email' => 'required|email', 'message' => 'required']));

        return back();
    }

    public function index()
    {
        return view('contacts', ['contacts' => Contact::paginate()]);
    }

    public function show(Contact $contact)
    {
        return view('contact', compact('contact'));
    }

    public function destroy(Contact $contact)
    {
        $contact->delete();

        return back();
    }
}
`,
    })).toEqual({});
    expect(see({
      "support/models.py": `from django.db import models\n\n\nclass Request(models.Model):\n    email = models.EmailField()\n    text = models.TextField()\n`,
      "support/views.py": `from django.contrib.auth.mixins import PermissionRequiredMixin
from django.views.generic import CreateView, DeleteView, DetailView, ListView, UpdateView

from .models import Request


class AskView(CreateView):
    model = Request
    fields = ["email", "text"]


class RequestList(StaffRequiredMixin, ListView):
    model = Request


class RequestDetail(StaffRequiredMixin, DetailView):
    model = Request


class RequestUpdate(StaffRequiredMixin, UpdateView):
    model = Request
    fields = ["text"]


class RequestDelete(StaffRequiredMixin, DeleteView):
    model = Request
`,
    })).toEqual({});
    expect(see({
      "src/main/java/shop/Order.java": `package shop;\n\n@Entity\npublic class Order {\n    @Id private Long id;\n    private String email;\n    private Long userId;\n}\n`,
      "src/main/java/shop/OrderController.java": `package shop;

@RestController
@RequestMapping("/api/orders")
public class OrderController {
    private final OrderRepository orderRepository;

    @PostMapping
    public Order place(@RequestBody OrderForm form) {
        return orderRepository.save(form.toOrder());
    }

    @GetMapping
    @PreAuthorize("hasRole('ADMIN')")
    public List<Order> all() {
        return orderRepository.findAll();
    }

    @PutMapping("/{id}/ship")
    @PreAuthorize("hasRole('ADMIN')")
    public void ship(@PathVariable Long id) {
        orderRepository.ship(id);
    }

    @PutMapping("/{id}/refund")
    @PreAuthorize("hasRole('ADMIN')")
    public void refund(@PathVariable Long id) {
        orderRepository.refund(id);
    }

    @DeleteMapping("/{id}")
    @PreAuthorize("hasRole('ADMIN')")
    public void remove(@PathVariable Long id) {
        orderRepository.deleteById(id);
    }
}
`,
    })).toEqual({});
  });
});

const DJ_USER = `from django.contrib.auth.models import AbstractUser
from django.db import models


class User(AbstractUser):
    role = models.CharField(max_length=20, choices=[("member", "Member"), ("admin", "Admin")], default="member")
    credits = models.IntegerField(default=0)
    bio = models.TextField(blank=True)
`;
const DRF_ME = `from rest_framework import generics, permissions

from .serializers import MeSerializer


class Me(generics.RetrieveUpdateAPIView):
    serializer_class = MeSerializer
    permission_classes = [permissions.IsAuthenticated]

    def get_object(self):
        return self.request.user
`;
const drf = (inside: string, meta: string) => `from rest_framework import serializers

from .models import User


class MeSerializer(serializers.ModelSerializer):
${inside}    class Meta:
        model = User
${meta}`;
const USER_MODEL = `<?php
namespace App\\Models;

use Illuminate\\Foundation\\Auth\\User as Authenticatable;

class User extends Authenticatable
{
    protected $fillable = ['name', 'email', 'password'];

    protected $casts = ['is_admin' => 'boolean'];
}
`;
const USERS_TABLE = `<?php
use Illuminate\\Support\\Facades\\Schema;

return new class extends Migration {
    public function up(): void
    {
        Schema::create('users', function (Blueprint $table) {
            $table->id();
            $table->string('email');
            $table->boolean('is_admin')->default(false);
        });
    }
};
`;
const phpProfile = (save: string) => `<?php
namespace App\\Http\\Controllers;

use App\\Models\\User;
use Illuminate\\Http\\Request;

class ProfileController extends Controller
{
    public function update(Request $request)
    {
        ${save}

        return back();
    }
}
`;
const PROFILE_ROUTE = `<?php
use App\\Http\\Controllers\\ProfileController;
use Illuminate\\Support\\Facades\\Route;

Route::middleware('auth')->post('/profile', [ProfileController::class, 'update']);
`;
const goProfile = (save: string, tag = `json:"role"`) => `package main

import "github.com/gin-gonic/gin"

type User struct {
	ID       uint   \`gorm:"primaryKey" json:"id"\`
	Email    string \`json:"email"\`
	Password string \`json:"-"\`
	Role     string \`${tag}\`
}

func updateProfile(c *gin.Context) {
	var user User
	db.First(&user, c.GetUint("userID"))
	var input map[string]interface{}
	if err := c.ShouldBindJSON(&input); err != nil {
		c.JSON(400, gin.H{"error": "bad request"})
		return
	}
	${save}
	c.JSON(200, user)
}

func main() {
	r := gin.Default()
	api := r.Group("/api", AuthRequired())
	api.PUT("/profile", updateProfile)
}
`;

describe("genclass cyber: every field sent, by the ways a second reader tried", () => {
  pair(
    "a serializer that lists the role", "fields-role", "accounts/serializers.py:9",
    { "accounts/models.py": DJ_USER, "accounts/views.py": DRF_ME, "accounts/serializers.py": drf("", `        fields = ["id", "email", "bio", "role"]\n`) },
    { "accounts/serializers.py": drf("", `        fields = "__all__"\n        extra_kwargs = {"id": {"read_only": True}, "role": {"read_only": True}, "credits": {"read_only": True}, "is_staff": {"read_only": True}, "is_superuser": {"read_only": True}}\n`) },
    { "accounts/serializers.py": drf("", `        fields = "__all__"\n        extra_kwargs = {k: {"read_only": True} for k in ("role", "credits", "is_staff", "is_superuser")}\n`) },
    { "accounts/serializers.py": drf("", `        fields = ["id", "email", "bio", "role"]\n        read_only_fields = PROTECTED\n`) },
    { "accounts/serializers.py": drf("    role = serializers.SerializerMethodField()\n\n", `        fields = ["id", "email", "bio", "role"]\n`) },
    { "accounts/serializers.py": drf("", `        fields = ["id", "email", "bio", "role"]\n\n    def update(self, user, validated_data):\n        validated_data["role"] = user.role\n        return super().update(user, validated_data)\n`) },
  );
  pair(
    "Laravel's query builder knows no $fillable", "fields-role", "app/Http/Controllers/ProfileController.php:11",
    { ...LARAVEL, "app/Models/User.php": USER_MODEL, "database/migrations/2024_01_01_000000_create_users_table.php": USERS_TABLE, "routes/web.php": PROFILE_ROUTE, "app/Http/Controllers/ProfileController.php": phpProfile("User::where('id', auth()->id())->update($request->except('_token'));") },
    { "app/Http/Controllers/ProfileController.php": phpProfile("User::where('id', auth()->id())->update($request->only('name', 'email'));") },
    { "app/Http/Controllers/ProfileController.php": phpProfile("User::where('id', auth()->id())->update($request->except('_token', 'is_admin'));") },
    { "app/Http/Controllers/ProfileController.php": phpProfile("User::where('id', auth()->id())->first()->update($request->except('_token'));") },
    { "app/Http/Controllers/ProfileController.php": phpProfile("$data = $request->except('_token');\n        unset($data['is_admin']);\n        User::where('id', auth()->id())->update($data);") },
    { "app/Http/Controllers/ProfileController.php": phpProfile("User::where('id', auth()->id())->update($request->validate(['name' => 'required']));") },
  );
  pair(
    "Go, a body read into a map", "fields-role", "main.go:20",
    { "main.go": goProfile("db.Model(&user).Updates(input)") },
    { "main.go": goProfile(`db.Model(&user).Select("Email").Updates(input)`) },
    { "main.go": goProfile(`delete(input, "role")\n\tdb.Model(&user).Updates(input)`) },
    { "main.go": goProfile(`db.Model(&user).Updates(allowed(input))`) },
    { "main.go": goProfile(`db.Model(&user).Updates(map[string]any{"email": input["email"]})`) },
    { "main.go": goProfile("db.Model(&user).Updates(input)", `gorm:"<-:false" json:"role"`) },
  );
});
const TEMPLATE_DEPS = `from typing import Annotated

from fastapi import Depends, HTTPException
from sqlmodel import Session

SessionDep = Annotated[Session, Depends(get_db)]


def get_current_user(session: SessionDep, token: TokenDep) -> User:
    user = session.get(User, decode(token).sub)
    if not user:
        raise HTTPException(status_code=404, detail="User not found")
    return user


CurrentUser = Annotated[User, Depends(get_current_user)]


def get_current_active_superuser(current_user: CurrentUser) -> User:
    if not current_user.is_superuser:
        raise HTTPException(status_code=403, detail="The user doesn't have enough privileges")
    return current_user
`;
const TEMPLATE_MODELS = `from sqlmodel import Field, SQLModel


class UserBase(SQLModel):
    email: str
    is_active: bool = True
    is_superuser: bool = False
    full_name: str | None = None


class UserCreate(UserBase):
    password: str


class UserRegister(SQLModel):
    email: str
    password: str
    full_name: str | None = None


class UserUpdate(UserBase):
    password: str | None = None


class UserUpdateMe(SQLModel):
    full_name: str | None = None
    email: str | None = None


class User(UserBase, table=True):
    id: int = Field(default=None, primary_key=True)
    hashed_password: str


class Item(SQLModel, table=True):
    id: int = Field(default=None, primary_key=True)
    title: str
    owner_id: int = Field(foreign_key="user.id")
`;
const templateUsers = (own: string) => `from fastapi import APIRouter, Depends, HTTPException

from app import crud
from app.api.deps import CurrentUser, SessionDep, get_current_active_superuser
from app.models import User, UserCreate, UserRegister, UserUpdate, UserUpdateMe

router = APIRouter(prefix="/users", tags=["users"])


@router.post("/", dependencies=[Depends(get_current_active_superuser)])
def create_user(*, session: SessionDep, user_in: UserCreate):
    return crud.create_user(session=session, user_create=user_in)


@router.patch("/me")
def update_user_me(*, session: SessionDep, user_in: ${own}, current_user: CurrentUser):
    user_data = user_in.model_dump(exclude_unset=True)
    current_user.sqlmodel_update(user_data)
    session.add(current_user)
    session.commit()
    return current_user


@router.post("/signup")
def register_user(session: SessionDep, user_in: UserRegister):
    user_create = UserCreate.model_validate(user_in)
    return crud.create_user(session=session, user_create=user_create)


@router.patch("/{user_id}", dependencies=[Depends(get_current_active_superuser)])
def update_user(*, session: SessionDep, user_id: int, user_in: UserUpdate):
    db_user = session.get(User, user_id)
    db_user.sqlmodel_update(user_in.model_dump(exclude_unset=True))
    session.commit()
    return db_user
`;
const templateItems = (check: string) => `from fastapi import APIRouter, HTTPException
from sqlmodel import select

from app.api.deps import CurrentUser, SessionDep
from app.models import Item

router = APIRouter(prefix="/items", tags=["items"])


@router.get("/")
def read_items(session: SessionDep, current_user: CurrentUser):
    if current_user.is_superuser:
        return session.exec(select(Item)).all()
    return session.exec(select(Item).where(Item.owner_id == current_user.id)).all()


@router.delete("/{id}")
def delete_item(session: SessionDep, current_user: CurrentUser, id: int):
    item = session.get(Item, id)
    if not item:
        raise HTTPException(status_code=404, detail="Item not found")
${check}    session.delete(item)
    session.commit()
    return {"ok": True}
`;
const restful = (head: string, find: string) => `from flask_jwt_extended import get_jwt_identity, jwt_required
from flask_restful import Api, Resource

from .guards import invoice_owner
from .models import Invoice, db

api = Api()


class InvoiceList(Resource):
    @jwt_required()
    def get(self):
        return [i.total for i in Invoice.query.filter_by(user_id=get_jwt_identity()).all()]


class InvoiceOne(Resource):
${head}
    def get(self, invoice_id):
        return {"total": ${find}.total}


api.add_resource(InvoiceList, "/invoices")
api.add_resource(InvoiceOne, "/invoices/<int:invoice_id>")
`;
const ninja = (find: string, auth = "auth=JWTAuth()") => `from django.shortcuts import get_object_or_404
from ninja import Router

from .models import Invoice

router = Router()


@router.get("/", ${auth})
def mine(request):
    return Invoice.objects.filter(customer=request.auth)


@router.get("/{invoice_id}", ${auth})
def one(request, invoice_id: int):
    return get_object_or_404(${find})
`;

describe("genclass cyber: the starters people copy", () => {
  const template = { "app/api/deps.py": TEMPLATE_DEPS, "app/models.py": TEMPLATE_MODELS, "app/api/routes/users.py": templateUsers("UserUpdateMe"), "app/api/routes/items.py": templateItems("") };
  const checked = templateItems(`    if not current_user.is_superuser and (item.owner_id != current_user.id):\n        raise HTTPException(status_code=403, detail="Not enough permissions")\n`);
  pair("the FastAPI template, an item", RECORD, "app/api/routes/items.py:19", template, { "app/api/routes/items.py": checked });
  pair("the FastAPI template, the wrong schema", "fields-role", "app/api/routes/users.py:18", { ...template, "app/api/routes/items.py": checked, "app/api/routes/users.py": templateUsers("UserUpdate") }, { "app/api/routes/users.py": templateUsers("UserUpdateMe") });
  pair(
    "Flask-RESTful", RECORD, "app/invoices.py:19",
    { "app/models.py": FLASK_MODELS, "app/invoices.py": restful("    @jwt_required()", "Invoice.query.get_or_404(invoice_id)") },
    { "app/invoices.py": restful("    @jwt_required()", "Invoice.query.filter_by(id=invoice_id, user_id=get_jwt_identity()).first_or_404()") },
    { "app/invoices.py": restful("    method_decorators = [invoice_owner, jwt_required()]\n", "Invoice.query.get_or_404(invoice_id)") },
  );
  pair(
    "Django Ninja", RECORD, "billing/api.py:16",
    { "billing/models.py": DJ_INVOICE, "billing/api.py": ninja("Invoice, id=invoice_id") },
    { "billing/api.py": ninja("Invoice, id=invoice_id, customer=request.auth") },
  );
  it("Spring: one address for staff, the pages below it", () => {
    const at = (base: string, verb: string) => see({
      "src/main/java/shop/SecurityConfig.java": `package shop;\n\n@Configuration\npublic class SecurityConfig {\n    @Bean\n    SecurityFilterChain chain(HttpSecurity http) throws Exception {\n        return http.authorizeHttpRequests(a -> a\n            .requestMatchers("${base}").hasRole("ADMIN")\n            .anyRequest().authenticated()).build();\n    }\n}\n`,
      "src/main/java/shop/ItemController.java": `package shop;\n\n@RestController\n@RequestMapping("${base}")\npublic class ItemController {\n    private final ItemService service;\n\n    @GetMapping\n    public List<Item> all() {\n        return service.all();\n    }\n\n    @${verb}Mapping("/{id}")\n    public Item one(@PathVariable Long id) {\n        return service.one(id);\n    }\n}\n`,
    });
    expect(at("/api/admin/items", "Get")).toEqual({ "staff-route-any-user": ["src/main/java/shop/SecurityConfig.java:8"] });
    expect(at("/api/items", "Delete")).toEqual({ "staff-route-any-user": ["src/main/java/shop/SecurityConfig.java:8"] });
    expect(at("/api/items", "Get")).toEqual({});
  });
  it("Flask, a whole body on the account", () => {
    const save = (code: string) => see({ "app/models.py": FLASK_MODELS, "app/account.py": `from flask import Blueprint, jsonify, request, abort\nfrom flask_login import current_user, login_required\n\nfrom .models import User, db\n\nbp = Blueprint("account", __name__, url_prefix="/account")\n\n\n@bp.route("/", methods=["PATCH"])\n@login_required\ndef update():\n    data = request.get_json()\n${code}    db.session.commit()\n    return jsonify(ok=True)\n` });
    expect(save("    for key, value in data.items():\n        setattr(current_user, key, value)\n")).toEqual({ "fields-role": ["app/account.py:14"] });
    expect(save("    if set(data) - {\"email\"}:\n        abort(400)\n    for key, value in data.items():\n        setattr(current_user, key, value)\n")).toEqual({});
    expect(save("    jsonschema.validate(data, PROFILE)\n    for key, value in data.items():\n        setattr(current_user, key, value)\n")).toEqual({});
    expect(save("    for key, value in data.items():\n        if key in EDITABLE:\n            setattr(current_user, key, value)\n")).toEqual({});
  });
});
const railsInvoices = (inside: string) => ({
  "app/models/invoice.rb": "class Invoice < ApplicationRecord\n  belongs_to :user\nend\n",
  "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\n  before_action :authenticate_user!\nend\n",
  "app/controllers/invoices_controller.rb": `class InvoicesController < ApplicationController
${inside}  before_action :set_invoice, only: %i[show destroy]

  def index
    @invoices = current_user.invoices
  end

  def show; end

  def destroy
    @invoice.destroy
    redirect_to invoices_path
  end

  private

  def set_invoice
    @invoice = Invoice.find(params[:id])
  end
end
`,
});
const drfInvoices = (settings: string) => ({
  "shop/settings.py": `REST_FRAMEWORK = {\n${settings}\n}\n`,
  "billing/models.py": DJ_INVOICE,
  "billing/api.py": `from rest_framework import viewsets\n\nfrom .models import Invoice\nfrom .serializers import InvoiceSerializer\n\n\nclass InvoiceViewSet(viewsets.ModelViewSet):\n    queryset = Invoice.objects.all()\n    serializer_class = InvoiceSerializer\n\n    def perform_create(self, serializer):\n        serializer.save(customer=self.request.user)\n`,
});

describe("genclass cyber: checks said once for the whole app", () => {
  pair(
    "Rails, a concern", RECORD, "app/controllers/invoices_controller.rb:18",
    railsInvoices(""),
    { ...railsInvoices("  include Mine\n"), "app/controllers/concerns/mine.rb": "module Mine\n  extend ActiveSupport::Concern\n\n  included do\n    before_action :only_mine, only: %i[show destroy]\n  end\n\n  def only_mine\n    head :not_found unless @invoice.user_id == current_user.id\n  end\nend\n" },
    { "app/models/invoice.rb": "class Invoice < ApplicationRecord\n  include Mine\n  belongs_to :user\nend\n", "app/models/concerns/mine.rb": "module Mine\n  extend ActiveSupport::Concern\n\n  included do\n    default_scope { where(user: Current.user) }\n  end\nend\n" },
  );
  pair(
    "DRF, in the settings", RECORD, "billing/api.py:8",
    drfInvoices(`    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],`),
    drfInvoices(`    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated", "core.permissions.TheirsOnly"],`),
    drfInvoices(`    "DEFAULT_PERMISSION_CLASSES": ["rest_framework.permissions.IsAuthenticated"],\n    "DEFAULT_FILTER_BACKENDS": ["core.filters.TheirsOnly"],`),
  );
  it("the staff's own way in stays open", () => {
    const admin = (name: string, inside: string) => ({ [`app/controllers/admin/${name}_controller.rb`]: `class Admin::${name[0].toUpperCase()}${name.slice(1)}Controller < Admin::BaseController\n${inside}end\n` });
    const list = (model: string) => `  def index\n    @rows = ${model}.order(:email)\n  end\n\n  def destroy\n    ${model}.find(params[:id]).destroy\n    redirect_to admin_root_path\n  end\n`;
    const base = { "app/controllers/application_controller.rb": "class ApplicationController < ActionController::Base\nend\n", "app/controllers/admin/base_controller.rb": "class Admin::BaseController < ApplicationController\n  before_action :require_admin\nend\n", ...admin("users", list("User")), ...admin("coupons", list("Coupon")), ...admin("orders", list("Order")) };
    expect(see({ ...base, ...admin("sessions", `  skip_before_action :require_admin, only: %i[new create]\n\n  def new; end\n\n  def create\n    staff = Staff.find_by(email: params[:email])\n    if staff&.authenticate(params[:password])\n      begin_visit(staff)\n      redirect_to admin_root_path\n    else\n      render :new\n    end\n  end\n`) })).toEqual({});
    expect(see({ ...base, ...admin("payouts", `  skip_before_action :require_admin\n\n${list("Payout")}`) })).toEqual({ "staff-route-open": ["app/controllers/admin/payouts_controller.rb:2"] });
  });
  it("net/http, one wrapper inside the other", () => {
    const go = (wrap: string) => see({ "main.go": `package main

import "net/http"

type Invoice struct {
	ID     int64 \`db:"id"\`
	UserID int64 \`db:"user_id"\`
	Total  int64 \`db:"total"\`
}

func listInvoices(w http.ResponseWriter, r *http.Request) {
	rows, _ := db.Query("SELECT id, user_id, total FROM invoices WHERE user_id = $1", currentUser(r).ID)
	writeRows(w, rows)
}

func getInvoice(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var inv Invoice
	if err := db.QueryRow("SELECT id, user_id, total FROM invoices WHERE id = $1", id).Scan(&inv.ID, &inv.UserID, &inv.Total); err != nil {
		http.NotFound(w, r)
		return
	}
	json.NewEncoder(w).Encode(inv)
}

func theirs(next http.HandlerFunc) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		if holderOf(r.PathValue("id")) != currentUser(r).ID {
			http.NotFound(w, r)
			return
		}
		next(w, r)
	}
}

func main() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /invoices", requireLogin(listInvoices))
	mux.HandleFunc("GET /invoices/{id}", ${wrap})
	http.ListenAndServe(":8080", mux)
}
` });
    expect(go("requireLogin(getInvoice)")).toEqual({ [RECORD]: ["main.go:19"] });
    expect(go("requireLogin(theirs(getInvoice))")).toEqual({});
  });
  it("a model that sets the role itself", () => {
    const join = (model: string) => see({ ...LARAVEL, "app/Models/User.php": model, "routes/web.php": PROFILE_ROUTE.replace("middleware('auth')->", ""), "app/Http/Controllers/ProfileController.php": phpProfile("User::create($request->all());") });
    const model = (inside: string) => `<?php\nnamespace App\\Models;\n\nclass User extends Authenticatable\n{\n    protected $fillable = ['name', 'email', 'role'];\n${inside}}\n`;
    expect(join(model(""))).toEqual({ "fields-role": ["app/Http/Controllers/ProfileController.php:11"] });
    expect(join(model("\n    protected static function booted(): void\n    {\n        static::creating(function ($user) {\n            $user->role = 'member';\n        });\n    }\n"))).toEqual({});
  });
  it("Flask, a check before every staff page", () => {
    const admin = (guard: string) => see({ "app/models.py": FLASK_MODELS, "app/admin.py": `from flask import Blueprint, abort, request\nfrom flask_login import current_user, login_required\n\nfrom .models import Lead, User, db\n\nbp = Blueprint("admin", __name__, url_prefix="/admin")\n\n\n${guard}@bp.route("/users/<int:user_id>/delete", methods=["POST"])\n@login_required\ndef drop(user_id):\n    db.session.delete(User.query.get_or_404(user_id))\n    db.session.commit()\n    return "", 204\n\n\n@bp.route("/leads")\n@login_required\ndef leads():\n    if not current_user.is_admin:\n        abort(403)\n    return Lead.query.all()\n\n\n@bp.route("/people")\n@login_required\ndef people():\n    if not current_user.is_admin:\n        abort(403)\n    return User.query.all()\n` });
    expect(admin("")).toEqual({ "staff-route-any-user": ["app/admin.py:11"] });
    expect(admin(`@bp.before_request\ndef restrict():\n    if not current_user.is_admin:\n        abort(403)\n\n\n`)).toEqual({});
  });
});
