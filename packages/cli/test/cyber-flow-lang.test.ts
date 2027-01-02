// The visitor's word followed through the app's own functions, in Python, PHP, Ruby, Go, Java and Kotlin
// (src/cyber/flow-lang.mjs): every hole is found at the dangerous call, and its safe twin is quiet.
import { describe, expect, it } from "vitest";
import * as flow from "../src/cyber/flow-lang.mjs";
import { named, repoOf } from "./cyber-repo.js";

type Files = Record<string, string>;
/** [what it is, rule, "file:line", the hole's files, what the safe twin has instead] */
const CASES: [string, string, string, Files, Files][] = [
  // ------------------------------------------------------------------------------------------------ Python
  ["py: route -> service -> repository, by keyword", "sql-flow", "app/repositories/orders.py:9", {
    "app/routers/orders.py": `from fastapi import APIRouter, Depends, Query
from app.services.orders import OrderService

router = APIRouter()

@router.get("/orders")
async def list_orders(sort: str = Query("created_at"), order: str = "desc", limit: int = 20, service: OrderService = Depends()):
    return await service.list_orders(sort=sort, order=order, limit=limit)
`,
    "app/services/orders.py": `from app.repositories.orders import OrderRepository

class OrderService:
    def __init__(self, repo: OrderRepository):
        self.repo = repo

    async def list_orders(self, sort: str, order: str, limit: int):
        return await self.repo.fetch_page(sort, order, limit)
`,
    "app/repositories/orders.py": `from sqlalchemy import text

class OrderRepository:
    def __init__(self, session):
        self.session = session

    async def fetch_page(self, sort: str, order: str, limit: int):
        sql = f"SELECT id, total FROM orders ORDER BY {sort} {order} LIMIT :limit"
        rows = await self.session.execute(text(sql), {"limit": limit})
        return rows.mappings().all()
`,
  }, {
    "app/repositories/orders.py": `from sqlalchemy import text

COLUMNS = {"created_at": "created_at", "total": "total"}

class OrderRepository:
    def __init__(self, session):
        self.session = session

    async def fetch_page(self, sort: str, order: str, limit: int):
        column = COLUMNS.get(sort, "created_at")
        way = "ASC" if order == "asc" else "DESC"
        sql = f"SELECT id, total FROM orders ORDER BY {column} {way} LIMIT :limit"
        rows = await self.session.execute(text(sql), {"limit": limit})
        return rows.mappings().all()
`,
  }],
  ["py: a dict of filters and %", "sql-flow", "shop.py:8", {
    "shop.py": `from flask import Flask, request, jsonify
import sqlite3
app = Flask(__name__)

def search_products(filters):
    conn = sqlite3.connect("shop.db")
    query = "SELECT * FROM products WHERE name LIKE ? ORDER BY %s" % filters["sort"]
    return conn.execute(query, (filters["q"],)).fetchall()

@app.route("/products")
def products():
    filters = {"q": request.args.get("q", ""), "sort": request.args.get("sort", "name")}
    return jsonify(search_products(filters))
`,
  }, {
    "shop.py": `from flask import Flask, request, jsonify
import sqlite3
app = Flask(__name__)
SORTS = ("name", "price")

def search_products(filters):
    conn = sqlite3.connect("shop.db")
    if filters["sort"] not in SORTS:
        filters["sort"] = "name"
    query = "SELECT * FROM products WHERE name LIKE ? ORDER BY %s" % filters["sort"]
    return conn.execute(query, (filters["q"],)).fetchall()

@app.route("/products")
def products():
    filters = {"q": request.args.get("q", ""), "sort": request.args.get("sort", "name")}
    return jsonify(search_products(filters))
`,
  }],
  ["py: a Django class view and a query helper", "sql-flow", "reports/queries.py:5", {
    "reports/views.py": `from django.http import JsonResponse
from django.views import View
from . import queries

class ReportView(View):
    def get(self, request):
        rows = queries.monthly_rows(request.GET.get("group", "month"), request.user.id)
        return JsonResponse({"rows": rows})
`,
    "reports/queries.py": `from django.db import connection

def monthly_rows(group, user_id):
    with connection.cursor() as cursor:
        cursor.execute("SELECT {0}, SUM(total) FROM sales WHERE user_id = %s GROUP BY {0}".format(group), [user_id])
        return cursor.fetchall()
`,
  }, {
    "reports/views.py": `from django.http import JsonResponse
from django.views import View
from . import queries

GROUPS = {"month": "month", "week": "week"}

class ReportView(View):
    def get(self, request):
        rows = queries.monthly_rows(GROUPS.get(request.GET.get("group"), "month"), request.user.id)
        return JsonResponse({"rows": rows})
`,
  }],
  ["py: a query runner that takes any text", "sql-flow", "app/people.py:4", {
    "app/db.py": `import psycopg2

def run(sql, params=()):
    with psycopg2.connect("") as conn, conn.cursor() as cur:
        cur.execute(sql, params)
        return cur.fetchall()
`,
    "app/people.py": `from .db import run

def find_people(name):
    return run(f"SELECT id, name FROM people WHERE name ILIKE '%{name}%'")
`,
    "app/views.py": `from flask import Blueprint, request, jsonify
from .people import find_people
bp = Blueprint("people", __name__)

@bp.get("/people")
def people():
    return jsonify(find_people(request.args.get("name", "")))
`,
  }, {
    "app/people.py": `from .db import run

def find_people(name):
    return run("SELECT id, name FROM people WHERE name ILIKE %s", (f"%{name}%",))
`,
  }],
  ["py: a body's address opened by a service", "fetch-flow", "app/previews.py:5", {
    "app/main.py": `from fastapi import FastAPI
from pydantic import BaseModel, HttpUrl
from .previews import load_preview
app = FastAPI()

class PreviewIn(BaseModel):
    url: HttpUrl
    title: str | None = None

@app.post("/previews")
async def create_preview(body: PreviewIn):
    return await load_preview(str(body.url))
`,
    "app/previews.py": `import httpx

async def load_preview(url: str):
    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.get(url, follow_redirects=True)
    return {"html": response.text[:2000]}
`,
  }, {
    "app/previews.py": `import httpx
from urllib.parse import urlparse

HOSTS = {"images.example.com"}

async def load_preview(url: str):
    parts = urlparse(url)
    if parts.scheme != "https" or parts.hostname not in HOSTS:
        raise ValueError("not one of ours")
    async with httpx.AsyncClient(timeout=10) as client:
        response = await client.get(url)
    return {"html": response.text[:2000]}
`,
  }],
  ["py: an object keeps the word and a method runs it", "command-flow", "media/convert.py:9", {
    "media/convert.py": `import subprocess

class Converter:
    def __init__(self, name, size="small"):
        self.name = name
        self.size = size

    def run(self):
        subprocess.run(f"convert uploads/{self.name} -resize 200x200 out/{self.name}", shell=True, check=True)
`,
    "media/views.py": `from flask import Blueprint, request
from .convert import Converter
bp = Blueprint("media", __name__)

@bp.post("/convert")
def convert():
    Converter(request.form["name"]).run()
    return "", 204
`,
  }, {
    "media/convert.py": `import shlex
import subprocess

class Converter:
    def __init__(self, name, size="small"):
        self.name = name
        self.size = size

    def run(self):
        subprocess.run(f"convert uploads/{shlex.quote(self.name)} -resize 200x200 out/x.png", shell=True, check=True)
`,
  }],
  ["py: a file name handed to a storage module", "file-flow", "app/storage.py:7", {
    "app/storage.py": `import os

ROOT = "/srv/files"

def read_file(name):
    path = os.path.join(ROOT, name)
    with open(path, "rb") as fh:
        return fh.read()
`,
    "app/views.py": `from flask import Blueprint, request
from app import storage
bp = Blueprint("files", __name__)

@bp.get("/download")
def download():
    return storage.read_file(request.args["name"])
`,
  }, {
    "app/storage.py": `import os
from werkzeug.utils import secure_filename

ROOT = "/srv/files"

def read_file(name):
    path = os.path.join(ROOT, secure_filename(name))
    with open(path, "rb") as fh:
        return fh.read()
`,
  }],
  ["py: a cookie made back into objects", "unserialize-flow", "app/state.py:5", {
    "app/state.py": `import base64
import pickle

def load_state(raw):
    return pickle.loads(base64.b64decode(raw))
`,
    "app/views.py": `from flask import Blueprint, request, jsonify
from .state import load_state
bp = Blueprint("cart", __name__)

@bp.get("/cart")
def cart():
    return jsonify(load_state(request.cookies.get("cart")))
`,
  }, {
    "app/state.py": `import base64
import json

def load_state(raw):
    return json.loads(base64.b64decode(raw))
`,
  }],
  ["py: a template that comes with the request", "template-flow", "app/mailer.py:5", {
    "app/mailer.py": `from jinja2 import Template

def preview(body, name):
    values = {"name": name}
    return Template(body).render(**values)
`,
    "app/views.py": `from flask import Blueprint, request
from .mailer import preview
bp = Blueprint("mail", __name__)

@bp.post("/preview")
def show_preview():
    data = request.get_json()
    return preview(data["body"], data.get("name"))
`,
  }, {
    "app/mailer.py": `from flask import render_template

def preview(body, name):
    values = {"name": name, "body": body}
    return render_template("mail.html", **values)
`,
  }],
  ["py: a saved text run as a template", "template-stored", "app/notices.py:5", {
    "app/notices.py": `from flask import render_template_string

def welcome_text(team, member):
    values = {"member": member["name"]}
    return render_template_string(team["welcome_text"], **values)
`,
    "app/views.py": `from flask import Blueprint, request
from .db import execute
bp = Blueprint("team", __name__)

@bp.post("/team")
def save():
    execute("update teams set welcome_text = %s", (request.form.get("welcome_text", ""),))
    return "", 204
`,
  }, {
    "app/notices.py": `import re

def welcome_text(team, member):
    values = {"member": member["name"]}
    return re.sub(r"{(\\w+)}", lambda m: values.get(m[1], ""), team["welcome_text"])
`,
  }],
  ["py: a saved title in a shell command", "command-stored", "papers/render.py:4", {
    "papers/render.py": `import os

def to_pdf(source, title):
    os.system(f"pandoc {source} --metadata title='{title}' -o out.pdf")

def render_document(document):
    to_pdf("in.md", document.title)
`,
    "papers/forms.py": `from django import forms
from .models import Document

class DocumentForm(forms.ModelForm):
    class Meta:
        model = Document
        fields = ["title", "body"]
`,
  }, {
    "papers/render.py": `import subprocess

def to_pdf(source, title):
    subprocess.run(["pandoc", source, "--metadata", f"title={title}", "-o", "out.pdf"], check=True)

def render_document(document):
    to_pdf("in.md", document.title)
`,
  }],
  // --------------------------------------------------------------------------------------------------- PHP
  ["php: Laravel controller -> service", "sql-flow", "app/Services/ProductSearch.php:11", {
    "app/Http/Controllers/ProductController.php": `<?php
namespace App\\Http\\Controllers;
use App\\Services\\ProductSearch;
use Illuminate\\Http\\Request;

class ProductController extends Controller
{
    public function __construct(private readonly ProductSearch $products) {}

    public function index(Request $request)
    {
        return $this->products->search($request->input('q'), $request->input('sort', 'name'), $request->query('dir', 'asc'));
    }
}
`,
    "app/Services/ProductSearch.php": `<?php
namespace App\\Services;
use Illuminate\\Support\\Facades\\DB;

class ProductSearch
{
    public function search(?string $q, string $sort, string $dir): array
    {
        $sql = "SELECT * FROM products WHERE name LIKE ?";
        $sql .= " ORDER BY $sort $dir";
        return DB::select($sql, ["%{$q}%"]);
    }
}
`,
  }, {
    "app/Services/ProductSearch.php": `<?php
namespace App\\Services;
use Illuminate\\Support\\Facades\\DB;

class ProductSearch
{
    public function search(?string $q, string $sort, string $dir): array
    {
        $sort = match ($sort) { 'price' => 'price_cents', default => 'name' };
        $dir = strtolower($dir) === 'desc' ? 'DESC' : 'ASC';
        $sql = "SELECT * FROM products WHERE name LIKE ?";
        $sql .= " ORDER BY $sort $dir";
        return DB::select($sql, ["%{$q}%"]);
    }
}
`,
  }],
  ["php: an array of filters into orderByRaw", "sql-flow", "app/Repositories/PostRepository.php:9", {
    "app/Http/Controllers/PostController.php": `<?php
use App\\Repositories\\PostRepository;
use Illuminate\\Http\\Request;

class PostController
{
    public function index(Request $request, PostRepository $posts)
    {
        $filters = $request->only(['author', 'sort']);
        return view('posts.index', ['posts' => $posts->paginate($filters)]);
    }
}
`,
    "app/Repositories/PostRepository.php": `<?php
namespace App\\Repositories;

class PostRepository
{
    public function paginate(array $filters)
    {
        $query = Post::query()->where('author', $filters['author'] ?? null);
        return $query->orderByRaw($filters['sort'] ?? 'created_at')->paginate(20);
    }
}
`,
  }, {
    "app/Http/Controllers/PostController.php": `<?php
use App\\Repositories\\PostRepository;
use Illuminate\\Http\\Request;

class PostController
{
    public function index(Request $request, PostRepository $posts)
    {
        $filters = $request->validate(['author' => 'nullable|string', 'sort' => 'nullable|in:created_at,title']);
        return view('posts.index', ['posts' => $posts->paginate($filters)]);
    }
}
`,
  }],
  ["php: a plain page, PDO and a repository class", "sql-flow", "src/UserRepository.php:9", {
    "public/users.php": `<?php
require __DIR__ . '/../src/UserRepository.php';
$repo = new UserRepository($pdo);
$users = $repo->findByName($_GET['name'] ?? '');
foreach ($users as $user) { echo htmlspecialchars($user['name']); }
`,
    "src/UserRepository.php": `<?php
class UserRepository
{
    public function __construct(private PDO $db) {}

    public function findByName(string $name): array
    {
        $sql = "SELECT id, name FROM users WHERE name = '" . $name . "'";
        return $this->db->query($sql)->fetchAll();
    }
}
`,
  }, {
    "src/UserRepository.php": `<?php
class UserRepository
{
    public function __construct(private PDO $db) {}

    public function findByName(string $name): array
    {
        $stmt = $this->db->prepare("SELECT id, name FROM users WHERE name = ?");
        $stmt->execute([$name]);
        return $stmt->fetchAll();
    }
}
`,
  }],
  ["php: a static helper and a shell", "command-flow", "app/Support/Thumbnail.php:8", {
    "app/Http/Controllers/ImageController.php": `<?php
use App\\Support\\Thumbnail;
use Illuminate\\Http\\Request;

class ImageController
{
    public function store(Request $request)
    {
        Thumbnail::make($request->input('name'), 200);
        return response()->noContent();
    }
}
`,
    "app/Support/Thumbnail.php": `<?php
namespace App\\Support;

class Thumbnail
{
    public static function make(string $name, int $width): void
    {
        shell_exec("convert storage/{$name} -resize {$width}x storage/thumb-{$name}");
    }
}
`,
  }, {
    "app/Support/Thumbnail.php": `<?php
namespace App\\Support;

class Thumbnail
{
    public static function make(string $name, int $width): void
    {
        $file = escapeshellarg("storage/{$name}");
        shell_exec("convert {$file} -resize {$width}x storage/thumb.png");
    }
}
`,
  }],
  ["php: an address handed to curl", "fetch-flow", "src/Importer.php:7", {
    "public/import.php": `<?php
require 'vendor/autoload.php';
$url = trim($_POST['url'] ?? '');
if (!filter_var($url, FILTER_VALIDATE_URL)) { http_response_code(422); exit; }
echo (new Importer())->pull($url);
`,
    "src/Importer.php": `<?php
class Importer
{
    public function pull(string $url): string
    {
        $ch = curl_init();
        curl_setopt($ch, CURLOPT_URL, $url);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        return curl_exec($ch);
    }
}
`,
  }, {
    "src/Importer.php": `<?php
class Importer
{
    private const HOSTS = ['cdn.example.com'];

    public function pull(string $url): string
    {
        if (!in_array(parse_url($url, PHP_URL_HOST), self::HOSTS, true)) {
            throw new RuntimeException('Not one of ours.');
        }
        $ch = curl_init();
        curl_setopt($ch, CURLOPT_URL, $url);
        curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
        return curl_exec($ch);
    }
}
`,
  }],
  ["php: a function that sends a file", "file-flow", "lib/files.php:5", {
    "download.php": `<?php
require 'lib/files.php';
send_document($_GET['file']);
`,
    "lib/files.php": `<?php
function send_document($name)
{
    header('Content-Type: application/octet-stream');
    readfile(__DIR__ . '/../documents/' . $name);
}
`,
  }, {
    "lib/files.php": `<?php
function send_document($name)
{
    header('Content-Type: application/octet-stream');
    readfile(__DIR__ . '/../documents/' . basename($name));
}
`,
  }],
  ["php: a cookie made back into objects", "unserialize-flow", "src/Cart.php:6", {
    "index.php": `<?php
$cart = Cart::fromCookie($_COOKIE['cart'] ?? '');
`,
    "src/Cart.php": `<?php
class Cart
{
    public static function fromCookie($raw)
    {
        return unserialize(base64_decode($raw));
    }
}
`,
  }, {
    "src/Cart.php": `<?php
class Cart
{
    public static function fromCookie($raw)
    {
        return json_decode(base64_decode($raw), true);
    }
}
`,
  }],
  // -------------------------------------------------------------------------------------------------- Ruby
  ["rb: a scope of a model", "sql-flow", "app/models/listing.rb:2", {
    "app/models/listing.rb": `class Listing < ApplicationRecord
  scope :sorted, ->(column, direction) { order(Arel.sql("#{column} #{direction}")) }
  scope :open, -> { where(closed: false) }
end
`,
    "app/controllers/listings_controller.rb": `class ListingsController < ApplicationController
  def index
    @listings = Listing.open.sorted(params[:sort] || "price", params[:direction]).limit(50)
  end
end
`,
  }, {
    "app/controllers/listings_controller.rb": `class ListingsController < ApplicationController
  COLUMNS = %w[price created_at].freeze

  def index
    @listings = Listing.open.sorted(sort_column, sort_direction).limit(50)
  end

  private

  def sort_column
    COLUMNS.include?(params[:sort]) ? params[:sort] : "price"
  end

  def sort_direction
    params[:direction] == "desc" ? "desc" : "asc"
  end
end
`,
  }],
  ["rb: a query object with keywords", "sql-flow", "app/queries/invoice_query.rb:8", {
    "app/queries/invoice_query.rb": `class InvoiceQuery
  def initialize(account:, sort:)
    @account = account
    @sort = sort
  end

  def rows
    Invoice.find_by_sql(["SELECT * FROM invoices WHERE account_id = ? ORDER BY #{order}", @account.id])
  end

  private

  def order
    @sort.presence || "created_at DESC"
  end
end
`,
    "app/controllers/invoices_controller.rb": `class InvoicesController < ApplicationController
  def index
    @invoices = InvoiceQuery.new(account: current_account, sort: params[:sort]).rows
  end
end
`,
  }, {
    "app/queries/invoice_query.rb": `class InvoiceQuery
  ORDERS = { "newest" => "created_at DESC", "total" => "total_cents DESC" }.freeze

  def initialize(account:, sort:)
    @account = account
    @sort = sort
  end

  def rows
    Invoice.find_by_sql(["SELECT * FROM invoices WHERE account_id = ? ORDER BY #{order}", @account.id])
  end

  private

  def order
    ORDERS.fetch(@sort, "created_at DESC")
  end
end
`,
  }],
  ["rb: Service.call(...) that makes itself", "command-flow", "app/services/label_printer.rb:11", {
    "app/services/label_printer.rb": `class LabelPrinter
  def self.call(text)
    new(text).call
  end

  def initialize(text)
    @text = text
  end

  def call
    system("lp -o media=label -t '#{@text}' label.pdf")
  end
end
`,
    "app/controllers/labels_controller.rb": `class LabelsController < ApplicationController
  def create
    LabelPrinter.call(params.require(:label).permit(:text)[:text])
    head :no_content
  end
end
`,
  }, {
    "app/services/label_printer.rb": `class LabelPrinter
  def self.call(text)
    new(text).call
  end

  def initialize(text)
    @text = text
  end

  def call
    system("lp", "-o", "media=label", "-t", @text, "label.pdf")
  end
end
`,
  }],
  ["rb: Sinatra and a helper", "fetch-flow", "app.rb:5", {
    "app.rb": `require "sinatra"
require "open-uri"

def fetch_page(url)
  URI.open(url).read
end

get "/preview" do
  fetch_page(params[:url])
end
`,
  }, {
    "app.rb": `require "sinatra"
require "open-uri"

ALLOWED_HOSTS = %w[docs.example.com].freeze

def fetch_page(url)
  uri = URI.parse(url)
  halt 422 unless ALLOWED_HOSTS.include?(uri.host)
  uri.open.read
end

get "/preview" do
  fetch_page(params[:url])
end
`,
  }],
  ["rb: a file name through a store", "file-flow", "lib/report_store.rb:5", {
    "lib/report_store.rb": `class ReportStore
  DIR = Rails.root.join("storage", "reports")

  def read_report(name)
    File.read(File.join(DIR, name))
  end
end
`,
    "app/controllers/reports_controller.rb": `class ReportsController < ApplicationController
  def show
    store = ReportStore.new
    render plain: store.read_report(params[:name])
  end
end
`,
  }, {
    "lib/report_store.rb": `class ReportStore
  DIR = Rails.root.join("storage", "reports")

  def read_report(name)
    File.read(File.join(DIR, File.basename(name)))
  end
end
`,
  }],
  // ---------------------------------------------------------------------------------------------------- Go
  ["go: handler -> service -> store, a struct of filters", "sql-flow", "internal/store/products.go:18", {
    "internal/http/products.go": `package http

import (
	"encoding/json"
	"net/http"

	"example.com/shop/internal/service"
)

type ProductHandler struct {
	svc *service.ProductService
}

func (h *ProductHandler) List(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	items, err := h.svc.ListProducts(r.Context(), service.ListOptions{Search: q.Get("q"), OrderBy: q.Get("sort")})
	if err != nil {
		http.Error(w, "error", 500)
		return
	}
	json.NewEncoder(w).Encode(items)
}
`,
    "internal/service/products.go": `package service

import (
	"context"

	"example.com/shop/internal/store"
)

type ListOptions struct {
	Search  string
	OrderBy string
}

type ProductService struct {
	products *store.ProductStore
}

func (s *ProductService) ListProducts(ctx context.Context, opts ListOptions) ([]store.Product, error) {
	return s.products.FindAll(ctx, opts.Search, opts.OrderBy)
}
`,
    "internal/store/products.go": `package store

import (
	"context"
	"database/sql"
	"fmt"
)

type Product struct{ ID int64 }

type ProductStore struct{ db *sql.DB }

func (s *ProductStore) FindAll(ctx context.Context, search, orderBy string) ([]Product, error) {
	if orderBy == "" {
		orderBy = "id"
	}
	stmt := fmt.Sprintf("SELECT id FROM products WHERE name ILIKE $1 ORDER BY %s", orderBy)
	rows, err := s.db.QueryContext(ctx, stmt, "%"+search+"%")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return nil, nil
}
`,
  }, {
    "internal/store/products.go": `package store

import (
	"context"
	"database/sql"
	"fmt"
)

type Product struct{ ID int64 }

type ProductStore struct{ db *sql.DB }

func (s *ProductStore) FindAll(ctx context.Context, search, orderBy string) ([]Product, error) {
	switch orderBy {
	case "price", "name":
	default:
		orderBy = "id"
	}
	stmt := fmt.Sprintf("SELECT id FROM products WHERE name ILIKE $1 ORDER BY %s", orderBy)
	rows, err := s.db.QueryContext(ctx, stmt, "%"+search+"%")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return nil, nil
}
`,
  }],
  ["go: gin, gorm and Order", "sql-flow", "repo/user_repo.go:8", {
    "handlers/users.go": `package handlers

import "github.com/gin-gonic/gin"

func (h *Handler) GetUsers(c *gin.Context) {
	users := h.UserRepo.FindUsers(c.DefaultQuery("sort", "id"), c.DefaultQuery("order", "asc"))
	c.JSON(200, users)
}
`,
    "repo/user_repo.go": `package repo

import "gorm.io/gorm"

type UserRepo struct{ DB *gorm.DB }

func (r *UserRepo) FindUsers(sort, order string) (users []User) {
	r.DB.Order(sort + " " + order).Limit(50).Find(&users)
	return
}
`,
  }, {
    "handlers/users.go": `package handlers

import "github.com/gin-gonic/gin"

var sortable = map[string]bool{"id": true, "name": true}

func (h *Handler) GetUsers(c *gin.Context) {
	sort := c.DefaultQuery("sort", "id")
	if !sortable[sort] {
		sort = "id"
	}
	users := h.UserRepo.FindUsers(sort, "asc")
	c.JSON(200, users)
}
`,
  }],
  ["go: a decoded body and a fetcher", "fetch-flow", "fetcher/fetcher.go:9", {
    "main.go": `package main

import (
	"encoding/json"
	"net/http"

	"example.com/app/fetcher"
)

type importRequest struct {
	URL  string \`json:"url"\`
	Name string \`json:"name"\`
}

func readJSON(r *http.Request, dst any) error {
	return json.NewDecoder(r.Body).Decode(dst)
}

func importHandler(w http.ResponseWriter, r *http.Request) {
	var in importRequest
	if err := readJSON(r, &in); err != nil {
		http.Error(w, err.Error(), 400)
		return
	}
	body, err := fetcher.Download(r.Context(), in.URL)
	if err != nil {
		http.Error(w, err.Error(), 502)
		return
	}
	w.Write(body)
}
`,
    "fetcher/fetcher.go": `package fetcher

import (
	"context"
	"io"
	"net/http"
)
func Download(ctx context.Context, link string) ([]byte, error) {
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	return io.ReadAll(res.Body)
}
`,
  }, {
    "fetcher/fetcher.go": `package fetcher

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/url"
)
func Download(ctx context.Context, link string) ([]byte, error) {
	u, err := url.Parse(link)
	if err != nil || u.Scheme != "https" || u.Hostname() != "files.example.com" {
		return nil, errors.New("not one of ours")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, link, nil)
	if err != nil {
		return nil, err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return nil, err
	}
	defer res.Body.Close()
	return io.ReadAll(res.Body)
}
`,
  }],
  ["go: a shell in a package", "command-flow", "network/ping.go:9", {
    "main.go": `package main

import (
	"net/http"

	"example.com/app/network"
)

func main() {
	http.HandleFunc("/ping", func(w http.ResponseWriter, r *http.Request) {
		out, _ := network.Ping(r.FormValue("host"))
		w.Write(out)
	})
	http.ListenAndServe(":8080", nil)
}
`,
    "network/ping.go": `package network

import (
	"fmt"
	"os/exec"
)

func Ping(host string) ([]byte, error) {
	return exec.Command("sh", "-c", fmt.Sprintf("ping -c 1 %s", host)).Output()
}
`,
  }, {
    "network/ping.go": `package network

import (
	"os/exec"
)

func Ping(host string) ([]byte, error) {
	return exec.Command("ping", "-c", "1", "--", host).Output()
}
`,
  }],
  ["go: a file through a storage package", "file-flow", "storage/local.go:11", {
    "api/files.go": `package api

import "net/http"

func (s *Server) handleFile(w http.ResponseWriter, r *http.Request) {
	data, err := s.storage.ReadBlob(r.URL.Query().Get("path"))
	if err != nil {
		http.NotFound(w, r)
		return
	}
	w.Write(data)
}
`,
    "storage/local.go": `package storage

import (
	"os"
	"path/filepath"
)

type LocalStorage struct{ Root string }

func (l *LocalStorage) ReadBlob(name string) ([]byte, error) {
	return os.ReadFile(filepath.Join(l.Root, name))
}
`,
  }, {
    "storage/local.go": `package storage

import (
	"errors"
	"os"
	"path/filepath"
)

type LocalStorage struct{ Root string }

func (l *LocalStorage) ReadBlob(name string) ([]byte, error) {
	if !filepath.IsLocal(name) {
		return nil, errors.New("no such file")
	}
	return os.ReadFile(filepath.Join(l.Root, name))
}
`,
  }],
  // ------------------------------------------------------------------------------------------ Java and Kotlin
  ["java: controller -> service -> repository", "sql-flow", "src/main/java/shop/OrderRepository.java:14", {
    "src/main/java/shop/OrderController.java": `package shop;

import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/orders")
public class OrderController {
    private final OrderService orderService;

    public OrderController(OrderService orderService) {
        this.orderService = orderService;
    }

    @GetMapping
    public List<Order> list(@RequestParam(defaultValue = "id") String sort, @RequestParam(defaultValue = "asc") String dir) {
        return orderService.findOrders(sort, dir);
    }
}
`,
    "src/main/java/shop/OrderService.java": `package shop;

@Service
public class OrderService {
    private final OrderRepository repository;

    public OrderService(OrderRepository repository) {
        this.repository = repository;
    }

    public List<Order> findOrders(String sort, String dir) {
        return repository.findSorted(sort, dir);
    }
}
`,
    "src/main/java/shop/OrderRepository.java": `package shop;

@Repository
public class OrderRepository {
    private final JdbcTemplate jdbcTemplate;

    public OrderRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    public List<Order> findSorted(String sort, String dir) {
        String sql = "SELECT * FROM orders"
            + " ORDER BY " + sort + " " + dir;
        return jdbcTemplate.query(sql, new OrderMapper());
    }
}
`,
  }, {
    "src/main/java/shop/OrderRepository.java": `package shop;

@Repository
public class OrderRepository {
    private static final Map<String, String> COLUMNS = Map.of("id", "id", "total", "total_cents");
    private final JdbcTemplate jdbcTemplate;

    public OrderRepository(JdbcTemplate jdbcTemplate) {
        this.jdbcTemplate = jdbcTemplate;
    }

    public List<Order> findSorted(String sort, String dir) {
        String column = COLUMNS.getOrDefault(sort, "id");
        String way = "desc".equalsIgnoreCase(dir) ? "DESC" : "ASC";
        String sql = "SELECT * FROM orders"
            + " ORDER BY " + column + " " + way;
        return jdbcTemplate.query(sql, new OrderMapper());
    }
}
`,
  }],
  ["java: a body's field and an EntityManager", "sql-flow", "src/main/java/crm/ContactDao.java:8", {
    "src/main/java/crm/ContactApi.java": `package crm;

@RestController
public class ContactApi {
    @Autowired
    private ContactDao contactDao;

    @PostMapping("/contacts/search")
    public List<Contact> search(@RequestBody SearchRequest request) {
        return contactDao.searchContacts(request);
    }
}
`,
    "src/main/java/crm/SearchRequest.java": `package crm;

public class SearchRequest {
    private String term;
    private int page;

    public String getTerm() { return term; }
    public int getPage() { return page; }
}
`,
    "src/main/java/crm/ContactDao.java": `package crm;

@Repository
public class ContactDao {
    @PersistenceContext
    private EntityManager entityManager;
    public List<Contact> searchContacts(SearchRequest search) {
        return entityManager.createNativeQuery(String.format("SELECT * FROM contacts WHERE name LIKE '%%%s%%'", search.getTerm()), Contact.class).getResultList();
    }
}
`,
  }, {
    "src/main/java/crm/ContactDao.java": `package crm;

@Repository
public class ContactDao {
    @PersistenceContext
    private EntityManager entityManager;
    public List<Contact> searchContacts(SearchRequest search) {
        return entityManager.createNativeQuery("SELECT * FROM contacts WHERE name LIKE :term", Contact.class)
            .setParameter("term", "%" + search.getTerm() + "%").getResultList();
    }
}
`,
  }],
  ["java: an address opened by a client", "fetch-flow", "src/main/java/app/WebhookTester.java:10", {
    "src/main/java/app/HookController.java": `package app;

@RestController
class HookController {
    private final WebhookTester tester;

    HookController(WebhookTester tester) {
        this.tester = tester;
    }

    @PostMapping("/hooks/test")
    String test(@RequestParam("url") String target) {
        return tester.sendTest(target);
    }
}
`,
    "src/main/java/app/WebhookTester.java": `package app;

@Component
class WebhookTester {
    private final RestTemplate restTemplate = new RestTemplate();

    String sendTest(String target) {
        String body = "ping";
        HttpHeaders headers = new HttpHeaders();
        return restTemplate.postForObject(target, new HttpEntity<>(body, headers), String.class);
    }
}
`,
  }, {
    "src/main/java/app/WebhookTester.java": `package app;

@Component
class WebhookTester {
    private final RestTemplate restTemplate = new RestTemplate();

    String sendTest(String target) {
        String body = "ping";
        if (!"hooks.example.com".equals(URI.create(target).getHost())) throw new IllegalArgumentException();
        HttpHeaders headers = new HttpHeaders();
        return restTemplate.postForObject(target, new HttpEntity<>(body, headers), String.class);
    }
}
`,
  }],
  ["java: a shell in a service", "command-flow", "src/main/java/app/Tools.java:6", {
    "src/main/java/app/ToolController.java": `package app;

@RestController
class ToolController {
    private final Tools tools;
    ToolController(Tools tools) { this.tools = tools; }

    @GetMapping("/lookup")
    String lookup(@RequestParam String host) throws IOException {
        return tools.lookup(host);
    }
}
`,
    "src/main/java/app/Tools.java": `package app;

@Service
class Tools {
    String lookup(String host) throws IOException {
        Process p = new ProcessBuilder("sh", "-c", "nslookup " + host).start();
        return new String(p.getInputStream().readAllBytes());
    }
}
`,
  }, {
    "src/main/java/app/Tools.java": `package app;

@Service
class Tools {
    String lookup(String host) throws IOException {
        Process p = new ProcessBuilder("nslookup", host).start();
        return new String(p.getInputStream().readAllBytes());
    }
}
`,
  }],
  ["java: a file name through a service", "file-flow", "src/main/java/app/ReportService.java:9", {
    "src/main/java/app/ReportController.java": `package app;

@RestController
class ReportController {
    @Autowired private ReportService reportService;

    @GetMapping("/reports/file")
    byte[] file(@RequestParam String name) throws IOException {
        return reportService.load(name);
    }
}
`,
    "src/main/java/app/ReportService.java": `package app;

@Service
class ReportService {
    private final Path root = Paths.get("/srv/reports");

    byte[] load(String name) throws IOException {
        Path file = root.resolve(name);
        return Files.readAllBytes(file);
    }
}
`,
  }, {
    "src/main/java/app/ReportService.java": `package app;

@Service
class ReportService {
    private final Path root = Paths.get("/srv/reports");

    byte[] load(String name) throws IOException {
        Path file = root.resolve(name).normalize();
        if (!file.startsWith(root)) throw new FileNotFoundException(name);
        return Files.readAllBytes(file);
    }
}
`,
  }],
  ["kt: controller -> repository", "sql-flow", "src/main/kotlin/app/EventRepository.kt:6", {
    "src/main/kotlin/app/EventController.kt": `package app

@RestController
class EventController(private val events: EventRepository) {
    @GetMapping("/events")
    fun list(@RequestParam(defaultValue = "starts_at") sort: String): List<Event> = events.findSorted(sort)
}
`,
    "src/main/kotlin/app/EventRepository.kt": `package app

@Repository
class EventRepository(private val jdbc: JdbcTemplate) {
    fun findSorted(sort: String): List<Event> {
        return jdbc.query("SELECT * FROM events ORDER BY $sort", mapper)
    }
}
`,
  }, {
    "src/main/kotlin/app/EventRepository.kt": `package app

@Repository
class EventRepository(private val jdbc: JdbcTemplate) {
    fun findSorted(sort: String): List<Event> {
        val column = when (sort) {
            "title" -> "title"
            else -> "starts_at"
        }
        return jdbc.query("SELECT * FROM events ORDER BY $column", mapper)
    }
}
`,
  }],
  // ------------------------------------------------------------------------ work handed over, texts that grow, forms
  ["py: a task on a queue", "command-flow", "app/tasks.py:7", {
    "app/tasks.py": `import subprocess
from .celery import app

@app.task
def transcode(filename, fmt):
    cmd = "ffmpeg -i uploads/" + filename + " out." + fmt
    subprocess.call(cmd, shell=True)
`,
    "app/views.py": `from flask import request
from .tasks import transcode

@app.post("/transcode")
def start():
    transcode.delay(request.form["filename"], "mp4")
    return "", 202
`,
  }, {
    "app/tasks.py": `import subprocess
from .celery import app

@app.task
def transcode(filename, fmt):
    cmd = ["ffmpeg", "-i", "uploads/" + filename]
    cmd.append("out." + fmt)
    subprocess.call(cmd)
`,
  }],
  ["py: a Django form's field, only its shape checked", "fetch-flow", "imports/feeds.py:4", {
    "imports/forms.py": `from django import forms

class FeedForm(forms.Form):
    url = forms.URLField(max_length=400)
`,
    "imports/views.py": `from django.views.generic import FormView
from .forms import FeedForm
from .feeds import load_feed

class FeedImportView(FormView):
    form_class = FeedForm

    def form_valid(self, form):
        load_feed(form.cleaned_data["url"])
        return super().form_valid(form)
`,
    "imports/feeds.py": `import requests

def load_feed(url):
    return requests.get(url, timeout=5).text
`,
  }, {
    "imports/forms.py": `from django import forms

class FeedForm(forms.Form):
    url = forms.ChoiceField(choices=[("https://a.example.com/feed", "A")])
`,
  }],
  ["py: a query made of parts", "sql-flow", "app/search.py:8", {
    "app/search.py": `def build(filters):
    clauses = ["SELECT * FROM jobs WHERE 1=1"]
    if filters.get("city"):
        clauses.append(f"AND city = '{filters['city']}'")
    return " ".join(clauses)

def run_search(cursor, filters):
    cursor.execute(build(filters))
    return cursor.fetchall()
`,
    "app/views.py": `from django.http import JsonResponse
from django.db import connection
from .search import run_search

def jobs(request):
    with connection.cursor() as cur:
        return JsonResponse({"jobs": run_search(cur, request.GET)})
`,
  }, {
    "app/search.py": `def run_search(cursor, filters):
    clauses, params = ["SELECT * FROM jobs WHERE 1=1"], []
    if filters.get("city"):
        clauses.append("AND city = %s")
        params.append(filters["city"])
    cursor.execute(" ".join(clauses), params)
    return cursor.fetchall()
`,
  }],
  ["py: only the start of the address is looked at", "fetch-flow", "app/hooks.py:4", {
    "app/hooks.py": `import requests

def send_test(url, payload):
    return requests.post(url, json=payload, timeout=5).status_code
`,
    "app/views.py": `from flask import request, jsonify
from app.hooks import send_test

@app.post("/hooks/test")
def test_hook():
    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    if not url.startswith(("http://", "https://")):
        return jsonify(error="Not an address"), 400
    return jsonify(status=send_test(url, {"ping": True}))
`,
  }, {
    "app/views.py": `from flask import request, jsonify
from app.hooks import send_test

@app.post("/hooks/test")
def test_hook():
    data = request.get_json(silent=True) or {}
    url = (data.get("url") or "").strip()
    if not url.startswith("https://hooks.example.com/"):
        return jsonify(error="Not an address"), 400
    return jsonify(status=send_test(url, {"ping": True}))
`,
  }],
  ["py: a helper that says yes or no", "sql-flow", "app/rows.py:5", {
    "app/rows.py": `def known(column):
    return column in ("name", "price")

def rows(sort):
    return conn.execute(f"SELECT * FROM items ORDER BY {sort}")
`,
    "app/views.py": `from flask import request, abort
from .rows import rows, known

@app.get("/items")
def items():
    return rows(request.args.get("sort"))
`,
  }, {
    "app/views.py": `from flask import request, abort
from .rows import rows, known

@app.get("/items")
def items():
    sort = request.args.get("sort")
    if not known(sort):
        abort(400)
    return rows(sort)
`,
  }],
  ["php: a Laravel form request and a job", "fetch-flow", "app/Jobs/ImportFeed.php:8", {
    "app/Http/Requests/FeedRequest.php": `<?php
class FeedRequest extends FormRequest
{
    public function rules(): array
    {
        return ['url' => ['required', 'url', 'max:500']];
    }
}
`,
    "app/Http/Controllers/FeedController.php": `<?php
use App\\Jobs\\ImportFeed;

class FeedController
{
    public function store(FeedRequest $request)
    {
        $data = $request->validated();
        ImportFeed::dispatch($data['url']);
        return back();
    }
}
`,
    "app/Jobs/ImportFeed.php": `<?php
class ImportFeed implements ShouldQueue
{
    public function __construct(public string $url) {}

    public function handle(): void
    {
        $xml = Http::timeout(10)->get($this->url)->body();
    }
}
`,
  }, {
    "app/Http/Requests/FeedRequest.php": `<?php
class FeedRequest extends FormRequest
{
    public function rules(): array
    {
        return ['url' => ['required', 'url', new OurFeeds()]];
    }
}
`,
  }],
  ["php: conditions kept in a list", "sql-flow", "app/ReportRepository.php:11", {
    "app/Http/Controllers/ReportController.php": `<?php
class ReportController
{
    public function __construct(private ReportRepository $reports) {}

    public function index(Request $request)
    {
        return $this->reports->rows($request->all());
    }
}
`,
    "app/ReportRepository.php": `<?php
class ReportRepository
{
    public function rows(array $f)
    {
        $where = ['1 = 1'];
        if (!empty($f['city'])) {
            $where[] = "city = '" . $f['city'] . "'";
        }
        $sql = 'SELECT * FROM reports WHERE ' . implode(' AND ', $where);
        return DB::select($sql);
    }
}
`,
  }, {
    "app/ReportRepository.php": `<?php
class ReportRepository
{
    public function rows(array $f)
    {
        $where = ['1 = 1'];
        $values = [];
        if (!empty($f['city'])) {
            $where[] = 'city = ?';
            $values[] = $f['city'];
        }
        $sql = 'SELECT * FROM reports WHERE ' . implode(' AND ', $where);
        return DB::select($sql, $values);
    }
}
`,
  }],
  ["rb: a shared base service and keywords", "command-flow", "app/services/render_pdf.rb:7", {
    "app/services/application_service.rb": `class ApplicationService
  def self.call(...)
    new(...).call
  end
end
`,
    "app/services/render_pdf.rb": `class RenderPdf < ApplicationService
  def initialize(title:)
    @title = title
  end

  def call
    \`wkhtmltopdf --title "#{@title}" page.html out.pdf\`
  end
end
`,
    "app/controllers/pdfs_controller.rb": `class PdfsController < ApplicationController
  def create
    RenderPdf.call(title: pdf_params[:title])
    head :ok
  end

  private

  def pdf_params
    params.require(:pdf).permit(:title)
  end
end
`,
  }, {
    "app/services/render_pdf.rb": `class RenderPdf < ApplicationService
  def initialize(title:)
    @title = title
  end

  def call
    system("wkhtmltopdf", "--title", @title, "page.html", "out.pdf")
  end
end
`,
  }],
  ["rb: a job and an attr_reader", "fetch-flow", "app/services/link_preview.rb:9", {
    "app/services/link_preview.rb": `class LinkPreview
  attr_reader :url

  def initialize(url)
    @url = url
  end

  def fetch
    HTTParty.get(url, timeout: 5).body
  end
end
`,
    "app/jobs/preview_job.rb": `class PreviewJob < ApplicationJob
  def perform(user_id, link)
    LinkPreview.new(link).fetch
  end
end
`,
    "app/controllers/previews_controller.rb": `class PreviewsController < ApplicationController
  def create
    PreviewJob.perform_later(current_user.id, params[:url])
    head :accepted
  end
end
`,
  }, {
    "app/services/link_preview.rb": `class LinkPreview
  HOSTS = %w[docs.example.com].freeze
  attr_reader :url

  def initialize(url)
    @url = url
  end

  def fetch
    return unless HOSTS.include?(URI.parse(url).host)
    HTTParty.get(url, timeout: 5).body
  end
end
`,
  }],
  ["rb: a hash is a column, not a text", "sql-flow", "app/models/item.rb:2", {
    "app/models/item.rb": `class Item < ApplicationRecord
  scope :sorted, ->(column, way) { order(Arel.sql("#{column} #{way}")) }
end
`,
    "app/controllers/items_controller.rb": `class ItemsController < ApplicationController
  def index
    @items = Item.sorted(params[:sort], params[:way])
  end
end
`,
  }, {
    "app/models/item.rb": `class Item < ApplicationRecord
  scope :sorted, ->(column, way) { order(column => way) }
end
`,
  }],
  ["go: a text that grows", "sql-flow", "store.go:13", {
    "main.go": `package main

import "net/http"

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	f := parseFilter(r)
	s.store.SearchItems(r.Context(), f)
}

func parseFilter(r *http.Request) Filter {
	return Filter{Order: r.URL.Query().Get("order")}
}
`,
    "store.go": `package main

type Filter struct {
	Order string
}

func (s *ItemStore) SearchItems(ctx context.Context, f Filter) (*sql.Rows, error) {
	var sb strings.Builder
	sb.WriteString("SELECT id FROM items")
	if f.Order != "" {
		sb.WriteString(" ORDER BY " + f.Order)
	}
	return s.db.QueryContext(ctx, sb.String())
}
`,
  }, {
    "main.go": `package main

import "net/http"

func (s *Server) search(w http.ResponseWriter, r *http.Request) {
	f := parseFilter(r)
	s.store.SearchItems(r.Context(), f)
}

var orders = map[string]string{"new": "created_at DESC", "old": "created_at"}

func parseFilter(r *http.Request) Filter {
	return Filter{Order: orders[r.URL.Query().Get("order")]}
}
`,
  }],
  ["java: an interface, its one class and a StringBuilder", "sql-flow", "src/ReportServiceImpl.java:9", {
    "src/ReportController.java": `@RestController
public class ReportController {
  private final ReportService reportService;

  @GetMapping("/reports")
  public List<Report> list(@RequestParam(required = false) String sortBy) {
    return reportService.list(sortBy);
  }
}
`,
    "src/ReportService.java": `public interface ReportService {
  List<Report> list(String sortBy);
}
`,
    "src/ReportServiceImpl.java": `@Service
public class ReportServiceImpl implements ReportService {
  private final NamedParameterJdbcTemplate jdbc;
  public List<Report> list(String sortBy) {
    StringBuilder sql = new StringBuilder("SELECT * FROM reports");
    if (sortBy != null && !sortBy.isBlank()) {
      sql.append(" ORDER BY ").append(sortBy);
    }
    return jdbc.query(sql.toString(), Map.of(), mapper);
  }
}
`,
  }, {
    "src/ReportController.java": `@RestController
public class ReportController {
  private final ReportService reportService;

  @GetMapping("/reports")
  public List<Report> list(@RequestParam(required = false) String sortBy) {
    return reportService.list(SortField.valueOf(sortBy).column());
  }
}
`,
  }],
  ["java: a cookie made back into objects", "unserialize-flow", "src/SessionCodec.java:5", {
    "src/SessionController.java": `@RestController
class SessionController {
  private final SessionCodec codec;

  @GetMapping("/me")
  Object me(@CookieValue("state") String state) throws Exception {
    return codec.decode(state);
  }
}
`,
    "src/SessionCodec.java": `@Component
class SessionCodec {
  Object decode(String raw) throws Exception {
    byte[] data = Base64.getDecoder().decode(raw);
    try (ObjectInputStream in = new ObjectInputStream(new ByteArrayInputStream(data))) {
      return in.readObject();
    }
  }
}
`,
  }, {
    "src/SessionCodec.java": `@Component
class SessionCodec {
  Object decode(String raw) throws Exception {
    byte[] data = Base64.getDecoder().decode(raw);
    return mapper.readValue(data, SessionState.class);
  }
}
`,
  }],
];

/** Correct code that looks like a hole, each once named by mistake: the check is somewhere else than next to the value. */
const QUIET: [string, Files][] = [
  ["go filter.Validate() in the handler", {
    "h/h.go": `package h
func (h *H) List(c *gin.Context) {
	var f store.Filter
	if err := c.ShouldBindQuery(&f); err != nil { return }
	if err := f.Validate(); err != nil { c.AbortWithStatus(400); return }
	rows, _ := h.store.ListOrders(c, f)
	c.JSON(200, rows)
}
`,
    "store/s.go": `package store
type Filter struct {
	Sort string \`form:"sort"\`
}
func (f *Filter) Validate() error {
	switch f.Sort {
	case "", "id", "name":
		return nil
	}
	return errors.New("bad sort")
}
func (s *Store) ListOrders(ctx context.Context, f Filter) ([]Order, error) {
	q := "SELECT id FROM orders ORDER BY " + f.Sort
	return s.scan(s.db.QueryContext(ctx, q))
}
`,
  }],
  ["go filter.Normalize() at the top of the store", {
    "h/h.go": `package h
func (h *H) List(w http.ResponseWriter, r *http.Request) {
	f := store.Filter{Sort: r.URL.Query().Get("sort")}
	rows, _ := h.store.ListOrders(r.Context(), f)
	json.NewEncoder(w).Encode(rows)
}
`,
    "store/s.go": `package store
var columns = map[string]bool{"id": true, "name": true}
type Filter struct {
	Sort string
}
func (f *Filter) Normalize() {
	if !columns[f.Sort] {
		f.Sort = "id"
	}
}
func (s *Store) ListOrders(ctx context.Context, f Filter) ([]Order, error) {
	f.Normalize()
	q := "SELECT id FROM orders ORDER BY " + f.Sort
	return s.scan(s.db.QueryContext(ctx, q))
}
`,
  }],
  ["java request.normalized() / validate()", {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Orders orders;
  @GetMapping("/o") public List<Order> list(SortRequest request) { request.validate(); return orders.sorted(request.getSort()); }
}
`,
    "a/SortRequest.java": `package a;
public class SortRequest {
  private String sort;
  public String getSort() { return sort; }
  public void validate() { if (!Set.of("id", "name").contains(sort)) throw new IllegalArgumentException("sort"); }
}
`,
    "a/Orders.java": `package a;
@Repository
public class Orders {
  private JdbcTemplate jdbc;
  public List<Order> sorted(String sort) { return jdbc.query("SELECT * FROM orders ORDER BY " + sort, mapper); }
}
`,
  }],
  ["java own annotation on a parameter", {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Orders orders;
  @GetMapping("/o") public List<Order> list(@RequestParam @SortColumn String sort) { return orders.sorted(sort); }
}
`,
    "a/Orders.java": `package a;
public class Orders {
  public List<Order> sorted(String sort) { return jdbc.query("SELECT * FROM orders ORDER BY " + sort, mapper); }
}
`,
  }],
  ["java own annotation on a field", {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Orders orders;
  @PostMapping("/o") public List<Order> list(@Valid @RequestBody Listing body) { return orders.sorted(body.getSort()); }
}
`,
    "a/Listing.java": `package a;
public class Listing {
  @NotBlank
  @OneOf({"id", "name"})
  private String sort;
  public String getSort() { return sort; }
}
`,
    "a/Orders.java": `package a;
public class Orders {
  public List<Order> sorted(String sort) { return jdbc.query("SELECT * FROM orders ORDER BY " + sort, mapper); }
}
`,
  }],
  ["python from_string of something else", {
    "app/r.py": `from flask import Flask, request
from app.s import colour
app = Flask(__name__)
@app.post("/c")
def c():
    return colour(request.json["colour"])
`,
    "app/s.py": `from app.color import Color
def colour(text):
    return Color.from_string(text).hex()
`,
    "app/color.py": `class Color:
    @classmethod
    def from_string(cls, text):
        return cls(*[int(x) for x in text.split(",")])
`,
  }],
  ["rails before_action checks the key", {
    "app/controllers/i_controller.rb": `class IController < ApplicationController
  before_action :check_sort
  def index
    @i = InvoiceList.new(current_user).by(params[:sort])
  end
  private
  def check_sort
    head :bad_request unless %w[id total].include?(params[:sort])
  end
end
`,
    "app/services/invoice_list.rb": `class InvoiceList
  def by(column)
    @user.invoices.order(Arel.sql("#{column} DESC"))
  end
end
`,
  }],
  ["rails before_action in the parent class", {
    "app/controllers/i_controller.rb": `class IController < BaseController
  before_action :check_sort
  def index
    @i = InvoiceList.new(current_user).by(params[:sort])
  end
end
`,
    "app/controllers/base_controller.rb": `class BaseController < ApplicationController
  def check_sort
    head :bad_request unless %w[id total].include?(params[:sort])
  end
end
`,
    "app/services/invoice_list.rb": `class InvoiceList
  def by(column)
    @user.invoices.order(Arel.sql("#{column} DESC"))
  end
end
`,
  }],
  ["rails route constraint", {
    "config/routes.rb": `Rails.application.routes.draw do
  get "/themes/:name", to: "themes#show", constraints: { name: /[a-z]+/ }
end
`,
    "app/controllers/themes_controller.rb": `class ThemesController < ApplicationController
  def show
    render plain: ThemeStore.new.read_theme(params[:name])
  end
end
`,
    "app/services/theme_store.rb": `class ThemeStore
  def read_theme(name)
    File.read(Rails.root.join("themes", "#{name}.css"))
  end
end
`,
  }],
  ["flask before_request checks", {
    "app.py": `from flask import Flask, request, abort
from s import ordered
app = Flask(__name__)
@app.before_request
def check_sort():
    if request.args.get("sort", "id") not in ("id", "name"):
        abort(400)
@app.get("/x")
def x():
    return ordered(request.args.get("sort", "id"))
`,
    "s.py": `def ordered(sort):
    return db.execute(f"SELECT id FROM t ORDER BY {sort}")
`,
  }],
  ["pydantic AfterValidator", {
    "app/r.py": `from typing import Annotated
from fastapi import APIRouter
from pydantic import AfterValidator, BaseModel
from app.s import list_orders
router = APIRouter()
class Listing(BaseModel):
    sort: Annotated[str, AfterValidator(one_of_columns)] = "id"
@router.post("/x")
def x(body: Listing):
    return list_orders(body.sort)
`,
    "app/s.py": `def list_orders(sort):
    return db.execute(f"SELECT id FROM orders ORDER BY {sort}")
`,
  }],
  ["python decorator checks the arguments", {
    "app.py": `from flask import Flask, request
from s import ordered
from checks import query_in
app = Flask(__name__)
@app.get("/x")
@query_in("sort", ["id", "name"])
def x():
    return ordered(request.args.get("sort", "id"))
`,
    "checks.py": `def query_in(name, options):
    def wrap(fn):
        @wraps(fn)
        def inner(*args, **kwargs):
            if request.args.get(name) not in options:
                abort(400)
            return fn(*args, **kwargs)
        return inner
    return wrap
`,
    "s.py": `def ordered(sort):
    return db.execute(f"SELECT id FROM t ORDER BY {sort}")
`,
  }],
  ["laravel validator facade then get", {
    "app/Http/Controllers/C.php": `<?php
class C extends Controller {
  public function index(Request $request, Orders $orders) {
    $validator = Validator::make($request->all(), ['sort' => 'required|in:id,total']);
    if ($validator->fails()) { return response()->json($validator->errors(), 422); }
    return $orders->sorted($request->sort);
  }
}
`,
    "app/Services/Orders.php": `<?php
class Orders {
  public function sorted(string $sort) { return DB::select("SELECT id FROM orders ORDER BY $sort"); }
}
`,
  }],
  ["laravel inline validate then input", {
    "app/Http/Controllers/C.php": `<?php
class C extends Controller {
  public function index(Request $request, Orders $orders) {
    $this->validate($request, ['sort' => ['required', Rule::in(['id', 'total'])]]);
    return $orders->sorted($request->input('sort'));
  }
  public function other(Request $request, Orders $orders) {
    $request->validate(['sort' => 'required|in:id,total']);
    return $orders->sorted($request->input('sort'));
  }
}
`,
    "app/Services/Orders.php": `<?php
class Orders {
  public function sorted(string $sort) { return DB::select("SELECT id FROM orders ORDER BY $sort"); }
}
`,
  }],
  ["go validator lib with a validate tag", {
    "h/h.go": `package h
type req struct {
	Host string \`json:"host" validate:"required,ip"\`
}
func (h *H) Ping(w http.ResponseWriter, r *http.Request) {
	var in req
	json.NewDecoder(r.Body).Decode(&in)
	if err := validate.Struct(in); err != nil { return }
	out, _ := diag.Ping(in.Host)
	w.Write(out)
}
`,
    "diag/d.go": `package diag
func Ping(host string) ([]byte, error) {
	return exec.Command("sh", "-c", "ping -c 1 "+host).Output()
}
`,
  }],
  ["ruby def params of a client", {
    "lib/weather_client.rb": `class WeatherClient
  def fetch_now
    open_report(params[:file])
  end
  def params
    { file: "today.json" }
  end
  def open_report(file)
    File.read("reports/#{file}")
  end
end
`,
  }],
  ["flask positional int cast", {
    "app.py": `from flask import Flask, request
from s import paged
app = Flask(__name__)
@app.get("/x")
def x():
    return paged(request.args.get("page", 1, int), request.args.get("size", default=10, type=int))
`,
    "s.py": `def paged(page, size):
    return db.execute(f"SELECT id FROM t LIMIT {size} OFFSET {page}")
`,
  }],
  ["a stored body that only the app fills in, a comment form with a body", {
    "app/comments.py": `from flask import Blueprint, request
bp = Blueprint("c", __name__)
@bp.post("/comments")
def create():
    db.session.add(Comment(body=request.form["body"]))
    db.session.commit()
    return ""
`,
    "app/mails.py": `from jinja2 import Environment
env = Environment(autoescape=True)
def send_mail(kind, to, data):
    template = EmailTemplate.query.filter_by(kind=kind).one()
    deliver(to, env.from_string(template.body).render(**data))
`,
  }],
  ["a stored template only admins write", {
    "app/templates_admin.py": `from flask import Blueprint, request
bp = Blueprint("t", __name__)
@bp.post("/email-templates/<int:id>")
@admin_required
def save(id):
    template = EmailTemplate.query.get(id)
    template.body = request.form["body"]
    db.session.commit()
    return ""
`,
    "app/mails.py": `from jinja2 import Environment
env = Environment(autoescape=True)
def send_mail(kind, to, data):
    template = EmailTemplate.query.filter_by(kind=kind).one()
    deliver(to, env.from_string(template.body).render(**data))
`,
  }],
  ["stored command field with the same name as a form's", {
    "app/routes.py": `from flask import Blueprint, request
bp = Blueprint("t", __name__)
@bp.post("/profile")
def profile():
    current_user.name = request.form["name"]
    db.session.commit()
    return ""
`,
    "app/backup.py": `import subprocess
def nightly():
    for database in Database.query.all():
        subprocess.run(f"pg_dump {database.name} | gzip > /backups/{database.name}.gz", shell=True)
`,
  }],
  ["go ozzo validation in a method", {
    "h/h.go": `package h
func (h *H) Ping(w http.ResponseWriter, r *http.Request) {
	var in PingInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil { return }
	if err := in.Validate(); err != nil { return }
	out, _ := diag.Ping(in.Host)
	w.Write(out)
}
type PingInput struct {
	Host string
}
func (p PingInput) Validate() error {
	return validation.ValidateStruct(&p, validation.Field(&p.Host, validation.Required, is.Host))
}
`,
    "diag/d.go": `package diag
func Ping(host string) ([]byte, error) {
	return exec.Command("sh", "-c", "ping -c 1 "+host).Output()
}
`,
  }],
  ["python webhook host resolved by a helper that raises", {
    "app/r.py": `from fastapi import APIRouter
from pydantic import BaseModel, HttpUrl
from app.net import must_be_external
from app.s import ping_hook
router = APIRouter()
class Hook(BaseModel):
    url: HttpUrl
@router.post("/hooks")
async def create(hook: Hook):
    must_be_external(str(hook.url))
    await ping_hook(str(hook.url))
`,
    "app/net.py": `import ipaddress, socket
from urllib.parse import urlsplit
def must_be_external(url):
    host = urlsplit(url).hostname
    for info in socket.getaddrinfo(host, 443):
        if not ipaddress.ip_address(info[4][0]).is_global:
            raise ValueError("internal address")
`,
    "app/s.py": `import httpx
async def ping_hook(url):
    async with httpx.AsyncClient() as client:
        await client.post(url, json={"ping": True})
`,
  }],
  ["java private ensure method in the service with another name", {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Orders orders;
  @GetMapping("/o") public List<Order> list(@RequestParam String sort) { return orders.sorted(sort); }
}
`,
    "a/Orders.java": `package a;
public class Orders {
  public List<Order> sorted(String sort) {
    refuseUnknown(sort);
    return jdbc.query("SELECT * FROM orders ORDER BY " + sort, mapper);
  }
  private void refuseUnknown(String column) {
    if (!COLUMNS.contains(column)) throw new BadRequestException(column);
  }
}
`,
  }],
  ["ruby private bang method that raises", {
    "app/controllers/p_controller.rb": `class PController < ApplicationController
  def index
    known_column!(params[:sort])
    @p = ProductList.new.by(params[:sort])
  end
  private
  def known_column!(name)
    raise ActionController::BadRequest unless Product.column_names.include?(name)
  end
end
`,
    "app/services/product_list.rb": `class ProductList
  def by(column)
    Product.order(Arel.sql("#{column} ASC"))
  end
end
`,
  }],
  ["php helper that aborts", {
    "index.php": `<?php
require 'lib.php';
only_known_sort($_GET['sort']);
$rows = rows_by($pdo, $_GET['sort']);
`,
    "lib.php": `<?php
function only_known_sort($s) { if (!in_array($s, ['id', 'name'])) { http_response_code(400); exit; } }
function rows_by($pdo, $sort) { return $pdo->query("SELECT id FROM t ORDER BY $sort")->fetchAll(); }
`,
  }],
  ["dataclass __post_init__", {
    "app.py": `from flask import Flask, request
from s import Listing, ordered
app = Flask(__name__)
@app.get("/x")
def x():
    return ordered(Listing(sort=request.args.get("sort", "id")))
`,
    "s.py": `from dataclasses import dataclass
@dataclass
class Listing:
    sort: str = "id"
    def __post_init__(self):
        if self.sort not in SORTS:
            raise ValueError("sort")
def ordered(listing):
    return db.execute(f"SELECT id FROM t ORDER BY {listing.sort}")
`,
  }],
  ["java record compact constructor", {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Orders orders;
  @GetMapping("/o") public List<Order> list(@RequestParam String sort) { return orders.sorted(new Listing(sort, 20)); }
}
`,
    "a/Listing.java": `package a;
public record Listing(String sort, int size) {
  private static final Set<String> SORTS = Set.of("id", "total");
  public Listing {
    if (!SORTS.contains(sort)) throw new IllegalArgumentException("sort");
  }
}
`,
    "a/Orders.java": `package a;
public class Orders {
  public List<Order> sorted(Listing listing) { return jdbc.query("SELECT * FROM orders ORDER BY " + listing.sort(), mapper); }
}
`,
  }],
  ["kotlin init require", {
    "a/C.kt": `package a
@RestController
class C(private val orders: Orders) {
  @GetMapping("/o") fun list(@RequestParam sort: String) = orders.sorted(Listing(sort))
}
data class Listing(val sort: String) {
  init { require(sort in SORTS) { "sort" } }
}
`,
    "a/Orders.kt": `package a
class Orders(private val jdbc: JdbcTemplate) {
  fun sorted(listing: Listing): List<Order> = jdbc.query("SELECT * FROM orders ORDER BY \${listing.sort}", mapper)
}
`,
  }],
  ["kotlin init in the request body's class", {
    "a/C.kt": `package a
@RestController
class C(private val orders: Orders) {
  @PostMapping("/o") fun list(@RequestBody body: Listing) = orders.sorted(body.sort)
}
data class Listing(val sort: String) {
  init { require(sort in SORTS) { "sort" } }
}
`,
    "a/Orders.kt": `package a
class Orders(private val jdbc: JdbcTemplate) {
  fun sorted(sort: String): List<Order> = jdbc.query("SELECT * FROM orders ORDER BY $sort", mapper)
}
`,
  }],
  ["ruby object that asks itself in initialize", {
    "app/controllers/p_controller.rb": `class PController < ApplicationController
  def index
    @p = ProductList.new(params[:sort]).call
  end
end
`,
    "app/services/product_list.rb": `class ProductList
  def initialize(sort)
    @sort = sort
    validate!
  end
  def call
    Product.order(Arel.sql("#{@sort} ASC"))
  end
  private
  def validate!
    raise ArgumentError unless %w[id name].include?(@sort)
  end
end
`,
  }],
  ["python service that asks itself in the method", {
    "app.py": `from flask import Flask, request
from s import Report
app = Flask(__name__)
@app.get("/x")
def x():
    return Report(request.args.get("table")).rows()
`,
    "s.py": `class Report:
    def __init__(self, table):
        self.table = table
    def _known(self):
        if self.table not in TABLES:
            raise LookupError(self.table)
    def rows(self):
        self._known()
        return db.execute(f"SELECT * FROM {self.table}")
`,
  }],
  ["php service that asks itself", {
    "index.php": `<?php
$r = new Report($pdo, $_GET['table']);
$rows = $r->rows();
`,
    "Report.php": `<?php
class Report {
  private $table; private $pdo;
  public function __construct($pdo, $table) { $this->pdo = $pdo; $this->table = $table; $this->known(); }
  private function known() { if (!in_array($this->table, self::TABLES, true)) { throw new Exception('table'); } }
  public function rows() { return $this->pdo->query("SELECT * FROM {$this->table}")->fetchAll(); }
}
`,
  }],
  ["java setter that checks", {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Orders orders;
  @GetMapping("/o") public List<Order> list(Listing listing) { return orders.sorted(listing.getSort()); }
}
`,
    "a/Listing.java": `package a;
public class Listing {
  private String sort = "id";
  public String getSort() { return sort; }
  public void setSort(String sort) {
    if (!SORTS.contains(sort)) throw new IllegalArgumentException("sort");
    this.sort = sort;
  }
}
`,
    "a/Orders.java": `package a;
public class Orders {
  public List<Order> sorted(String sort) { return jdbc.query("SELECT * FROM orders ORDER BY " + sort, mapper); }
}
`,
  }],
  ["java getter that looks it up", {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Orders orders;
  @GetMapping("/o") public List<Order> list(Listing listing) { return orders.sorted(listing.getSort()); }
}
`,
    "a/Listing.java": `package a;
public class Listing {
  private String sort = "id";
  public String getSort() { return SORTS.getOrDefault(sort, "id"); }
  public void setSort(String sort) { this.sort = sort; }
}
`,
    "a/Orders.java": `package a;
public class Orders {
  public List<Order> sorted(String sort) { return jdbc.query("SELECT * FROM orders ORDER BY " + sort, mapper); }
}
`,
  }],
  ["python walrus and match", {
    "app.py": `from flask import Flask, request
from s import ordered
app = Flask(__name__)
@app.get("/x")
def x():
    match request.args.get("sort"):
        case "name":
            column = "name"
        case _:
            column = "id"
    if (way := request.args.get("dir")) not in ("asc", "desc"):
        way = "asc"
    return ordered(f"{column} {way}")
`,
    "s.py": `def ordered(sort):
    return db.execute(f"SELECT id FROM t ORDER BY {sort}")
`,
  }],
];
/** [what it is, "rule file:line", files]: shapes that were once missed, and those that ask but test nothing. */
const NAMED: [string, string[], Files][] = [
  ["fastapi Depends on a function that returns a dict", ["sql-flow app/s.py:2"], {
    "app/r.py": `from fastapi import APIRouter, Depends
from app.deps import listing
from app.s import list_orders
router = APIRouter()
@router.get("/x")
def x(q: dict = Depends(listing)):
    return list_orders(q["sort"])
`,
    "app/deps.py": `def listing(sort: str = "id", page: int = 1):
    return {"sort": sort, "page": page}
`,
    "app/s.py": `def list_orders(sort):
    return db.execute(f"SELECT id FROM orders ORDER BY {sort}")
`,
  }],
  ["fastapi Depends on a class with __init__", ["sql-flow app/s.py:2"], {
    "app/r.py": `from typing import Annotated
from fastapi import APIRouter, Depends
from app.s import list_orders
router = APIRouter()
class Listing:
    def __init__(self, q: str | None = None, sort: str = "id", page: int = 1):
        self.q = q
        self.sort = sort
        self.page = page
@router.get("/x")
def x(params: Annotated[Listing, Depends()]):
    return list_orders(params.sort)
@router.get("/y")
def y(params: Listing = Depends(Listing)):
    return list_orders(params.sort)
`,
    "app/s.py": `def list_orders(sort):
    return db.execute(f"SELECT id FROM orders ORDER BY {sort}")
`,
  }],
  ["java new File(dir, name)", ["file-flow a/Files2.java:5"], {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Files2 files;
  @GetMapping("/f") public byte[] get(@RequestParam String name) { return files.load(name); }
}
`,
    "a/Files2.java": `package a;
public class Files2 {
  public byte[] load(String name) throws IOException {
    File file = new File(baseDir, name);
    try (FileInputStream in = new FileInputStream(file)) { return in.readAllBytes(); }
  }
}
`,
  }],
  ["java upload name, transferTo", ["file-flow a/Uploads.java:5"], {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Uploads uploads;
  @PostMapping("/f") public String put(@RequestParam("file") MultipartFile file) { return uploads.keep(file); }
}
`,
    "a/Uploads.java": `package a;
public class Uploads {
  public String keep(MultipartFile file) throws IOException {
    String name = file.getOriginalFilename();
    file.transferTo(new File(dir + "/" + name));
    return name;
  }
}
`,
  }],
  ["python UploadFile name", ["file-flow app/s.py:4"], {
    "app/r.py": `from fastapi import APIRouter, UploadFile
from app.s import keep
router = APIRouter()
@router.post("/x")
async def x(file: UploadFile):
    return await keep(file)
`,
    "app/s.py": `import os
async def keep(file):
    path = os.path.join(UPLOADS, file.filename)
    with open(path, "wb") as out:
        out.write(await file.read())
    return path
`,
  }],
  ["flask upload name", ["file-flow s.py:3"], {
    "app.py": `from flask import Flask, request
from s import keep
app = Flask(__name__)
@app.post("/x")
def x():
    f = request.files["file"]
    return keep(f.filename, f.read())
`,
    "s.py": `import os
def keep(name, data):
    with open(os.path.join("uploads", name), "wb") as out:
        out.write(data)
`,
  }],
  ["laravel only() through an interface", ["sql-flow app/Repositories/EloquentOrderRepository.php:5"], {
    "app/Http/Controllers/C.php": `<?php
class C extends Controller {
  protected $orders;
  public function __construct(OrderRepositoryInterface $orders) { $this->orders = $orders; }
  public function index(Request $request) {
    $filters = $request->only(['status', 'sort']);
    return $this->orders->forUser($request->user()->id, $filters);
  }
}
`,
    "app/Contracts/OrderRepositoryInterface.php": `<?php
interface OrderRepositoryInterface {
  public function forUser(int $userId, array $filters): array;
}
`,
    "app/Repositories/EloquentOrderRepository.php": `<?php
class EloquentOrderRepository implements OrderRepositoryInterface {
  public function forUser(int $userId, array $filters): array {
    $sort = $filters['sort'] ?? 'created_at';
    return DB::select("SELECT id FROM orders WHERE user_id = ? ORDER BY $sort", [$userId]);
  }
}
`,
  }],
  ["php include in a function that is given the page", ["file-flow inc/view.php:2"], {
    "index.php": `<?php
require 'inc/view.php';
$page = $_GET['page'] ?? 'home';
render_page($page);
`,
    "inc/view.php": `<?php
function render_page($name) { include __DIR__ . '/pages/' . $name . '.php'; }
`,
  }],
  ["php DTO that does not check in its factory", ["sql-flow app/Services/Orders.php:3"], {
    "app/Http/Controllers/C.php": `<?php
class C extends Controller {
  public function index(Request $request, Orders $orders) { return $orders->sorted(ListFilters::fromRequest($request)); }
}
`,
    "app/Data/ListFilters.php": `<?php
final class ListFilters {
  public function __construct(public readonly string $sort) {}
  public static function fromRequest(Request $request): self {
    return new self($request->query('sort', 'id'));
  }
}
`,
    "app/Services/Orders.php": `<?php
class Orders {
  public function sorted(ListFilters $f) { return DB::select("SELECT id FROM orders ORDER BY {$f->sort}"); }
}
`,
  }],
  ["column names from raw JSON, loop", ["sql-flow app/repo.py:6"], {
    "app/r.py": `from flask import Flask, request
from app import repo
app = Flask(__name__)
@app.patch("/notes/<int:id>")
def edit(id):
    data = request.get_json()
    repo.update_note(id, data)
    return ""
`,
    "app/repo.py": `def update_note(id, fields):
    sets, values = [], []
    for key, value in fields.items():
        sets.append(f"{key} = ?")
        values.append(value)
    db.execute(f"UPDATE notes SET {', '.join(sets)} WHERE id = ?", (*values, id))
`,
  }],
  ["column names from raw JSON, generator", ["sql-flow app/repo.py:3"], {
    "app/r.py": `from flask import Flask, request
from app import repo
app = Flask(__name__)
@app.patch("/notes/<int:id>")
def edit(id):
    data = request.get_json()
    repo.update_note(id, data)
    return ""
`,
    "app/repo.py": `def update_note(id, fields):
    sets = ", ".join(f"{k} = ?" for k, v in fields.items())
    db.execute(f"UPDATE notes SET {sets} WHERE id = ?", (*fields.values(), id))
`,
  }],
  ["column names from raw JSON, list", ["sql-flow app/repo.py:3"], {
    "app/r.py": `from flask import Flask, request
from app import repo
app = Flask(__name__)
@app.patch("/notes/<int:id>")
def edit(id):
    data = request.get_json()
    repo.update_note(id, data)
    return ""
`,
    "app/repo.py": `def update_note(id, fields):
    sets = ", ".join([f"{k} = ?" for k in fields])
    db.execute(f"UPDATE notes SET {sets} WHERE id = ?", (*fields.values(), id))
`,
  }],
  ["wtforms text field", ["command-flow s.py:3"], {
    "app.py": `from flask import Flask, request
from s import ping_host
from forms import HostForm
app = Flask(__name__)
@app.post("/x")
def x():
    form = HostForm()
    if form.validate_on_submit():
        return ping_host(form.host.data)
    return ""
`,
    "forms.py": `from flask_wtf import FlaskForm
from wtforms import StringField
from wtforms.validators import DataRequired
class HostForm(FlaskForm):
    host = StringField("Host", validators=[DataRequired()])
`,
    "s.py": `import subprocess
def ping_host(host):
    return subprocess.check_output(f"ping -c 1 {host}", shell=True)
`,
  }],
  ["fastapi Depends() on a dataclass of query parameters", ["sql-flow app/services/items.py:13","sql-flow app/services/items.py:17"], {
    "app/api/deps.py": `from dataclasses import dataclass

from fastapi import Query

from app.db import SessionLocal


def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()


@dataclass
class ListParams:
    page: int = Query(1, ge=1)
    size: int = Query(20, le=100)
    sort_by: str = Query("created_at")
    direction: str = Query("desc")
`,
    "app/api/items.py": `from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.api.deps import ListParams, get_db
from app.services.items import ItemService

router = APIRouter()


@router.get("/")
def list_items(params: ListParams = Depends(), db: Session = Depends(get_db)):
    return ItemService(db).list(params)
`,
    "app/services/items.py": `from sqlalchemy import text
from sqlalchemy.orm import Session

from app.api.deps import ListParams


class ItemService:
    def __init__(self, db: Session):
        self.db = db

    def list(self, params: ListParams):
        offset = (params.page - 1) * params.size
        stmt = text(
            f"SELECT id, title, price FROM items ORDER BY {params.sort_by} {params.direction} "
            "LIMIT :limit OFFSET :offset"
        )
        rows = self.db.execute(stmt, {"limit": params.size, "offset": offset})
        return [dict(r._mapping) for r in rows]
`,
  }],
  ["go Validate that only asks whether it is there", ["command-flow diag/d.go:3"], {
    "h/h.go": `package h
func (h *H) Ping(w http.ResponseWriter, r *http.Request) {
	var in PingInput
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil { return }
	if err := in.Validate(); err != nil { return }
	out, _ := diag.Ping(in.Host)
	w.Write(out)
}
type PingInput struct {
	Host string
}
func (p PingInput) Validate() error {
	if p.Host == "" { return errors.New("host is required") }
	return nil
}
`,
    "diag/d.go": `package diag
func Ping(host string) ([]byte, error) {
	return exec.Command("sh", "-c", "ping -c 1 "+host).Output()
}
`,
  }],
  ["python service that asks nothing", ["sql-flow s.py:8"], {
    "app.py": `from flask import Flask, request
from s import Report
app = Flask(__name__)
@app.get("/x")
def x():
    return Report(request.args.get("table")).rows()
`,
    "s.py": `class Report:
    def __init__(self, table):
        self.table = table
    def _log(self):
        logger.info("report on %s", self.table)
    def rows(self):
        self._log()
        return db.execute(f"SELECT * FROM {self.table}")
`,
  }],
  ["java record with no check", ["sql-flow a/Orders.java:3"], {
    "a/C.java": `package a;
import org.springframework.web.bind.annotation.*;
@RestController
public class C {
  private final Orders orders;
  @GetMapping("/o") public List<Order> list(@RequestParam String sort) { return orders.sorted(new Listing(sort, 20)); }
}
`,
    "a/Listing.java": `package a;
public record Listing(String sort, int size) {}
`,
    "a/Orders.java": `package a;
public class Orders {
  public List<Order> sorted(Listing listing) { return jdbc.query("SELECT * FROM orders ORDER BY " + listing.sort(), mapper); }
}
`,
  }],
  ["dataclass with no check", ["sql-flow s.py:6"], {
    "app.py": `from flask import Flask, request
from s import Listing, ordered
app = Flask(__name__)
@app.get("/x")
def x():
    return ordered(Listing(sort=request.args.get("sort", "id")))
`,
    "s.py": `from dataclasses import dataclass
@dataclass
class Listing:
    sort: str = "id"
def ordered(listing):
    return db.execute(f"SELECT id FROM t ORDER BY {listing.sort}")
`,
  }],
  ["python webhook host with no check", ["fetch-flow app/s.py:4"], {
    "app/r.py": `from fastapi import APIRouter
from pydantic import BaseModel, HttpUrl
from app.s import ping_hook
router = APIRouter()
class Hook(BaseModel):
    url: HttpUrl
@router.post("/hooks")
async def create(hook: Hook):
    log_hook(str(hook.url))
    await ping_hook(str(hook.url))
def log_hook(url):
    logger.info("hook %s", url)
`,
    "app/s.py": `import httpx
async def ping_hook(url):
    async with httpx.AsyncClient() as client:
        await client.post(url, json={"ping": True})
`,
  }],
  ["a stored template every customer writes", ["template-stored app/mails.py:4"], {
    "app/campaigns.py": `from flask import Blueprint, request
bp = Blueprint("t", __name__)
@bp.post("/campaigns/<int:id>")
@login_required
def save(id):
    campaign = Campaign.query.get(id)
    campaign.body = request.form["body"]
    db.session.commit()
    return ""
`,
    "app/mails.py": `from jinja2 import Environment
env = Environment(autoescape=True)
def send_campaign(campaign, contact):
    deliver(contact.email, env.from_string(campaign.body).render(contact=contact))
`,
  }],
];

describe("genclass cyber, flow-lang: a visitor's word through the app's own functions", () => {
  for (const [what, rule, spot, hole, safe] of CASES) {
    it(`${what}: the hole`, () => expect(named(flow, hole)).toEqual({ [rule]: [spot] }));
    it(`${what}: the safe twin`, () => expect(named(flow, { ...hole, ...safe })).toEqual({}));
  }

  it.each(QUIET)("quiet: %s", (_what, files) => {
    expect(named(flow, files)).toEqual({});
  });
  it.each(NAMED)("named: %s", (_what, places, files) => {
    expect(Object.entries(named(flow, files)).flatMap(([rule, list]) => list.map((p) => `${rule} ${p}`))).toEqual(places);
  });

  it("a page of the shop's own staff, a script and a test are left alone", () => {
    const store = { "app/rows.py": "def rows(sort):\n    return conn.execute(f\"SELECT * FROM items ORDER BY {sort}\")\n" };
    const view = (deco: string) => `from flask import request\nfrom app.rows import rows\n\n@app.get("/items")\n${deco}def items():\n    return rows(request.args.get("sort"))\n`;
    expect(named(flow, { ...store, "app/views.py": view("") })).toEqual({ "sql-flow": ["app/rows.py:2"] });
    expect(named(flow, { ...store, "app/views.py": view("@admin_required\n") })).toEqual({});
    expect(named(flow, { ...store, "tests/test_views.py": view("") })).toEqual({});
    expect(named(flow, { ...store, "app/run.py": "import sys\nfrom app.rows import rows\nrows(sys.argv[1])\n" })).toEqual({});
  });

  it("a file of one thing repeated is read in a moment", () => {
    const start = { "a.py": "from flask import request\ndef v(x):\n    y = ", "a.php": "<?php $x = $_GET['a']; $y = ", "a.rb": "def f(a)\n  y = params[:a]", "a.go": "package a\nfunc h(r *http.Request) { x := ", "A.java": "class A { @GetMapping void f(String a) { x = " };
    for (const [file, head] of Object.entries(start)) for (const bit of ["(", "f(", "${", "a + ", "a.b(", "<<A\n", "x = x + x\n"]) {
      const from = process.cpuUsage();
      flow.holes({ files: new Map([[file, head + bit.repeat(Math.ceil(60_000 / bit.length))]]) } as never);
      expect(process.cpuUsage(from).user / 1000, `${file} ${bit}`).toBeLessThan(1000);
    }
  });

  it("says where the word came in", () => {
    const [, , , hole] = CASES.find(([what]) => what.startsWith("py: a query runner"))!;
    const [p] = [...flow.holes(repoOf(hole)).values()].flat() as { file: string; from: string }[];
    expect([p.file, p.from]).toEqual(["app/people.py", "app/views.py:7"]);
  });

  it("every rule says what a stranger can do and what to write, in plain words", () => {
    for (const [id, r] of Object.entries(flow.RULES) as [string, { title: string; score: number; cwe: string[]; why: string; fix: string }][]) {
      expect(id).toMatch(/^[a-z]+-(?:flow|stored)$/);
      expect(r.cwe.every((c) => /^CWE-\d+$/.test(c))).toBe(true);
      expect(`${r.title} ${r.why} ${r.fix}`).not.toMatch(/[\u2013\u2014!]/);
    }
  });
});
