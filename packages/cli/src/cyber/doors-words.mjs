// For the ways in (doors.mjs): what one file is, which words show who is asking, and what a handler's own text shows (what
// it takes, what it does, which check it makes). Reads text only: no rule and no list of ways in is made here.

import { resolveImport } from "../code.mjs";
import { openFile } from "./base.mjs";
import { goGuard, pyGuard, pyNeeds, remembered } from "./doors-guard-lang.mjs";
import { NO_GUARD, plainRe } from "./doors-guard.mjs";
import { hide } from "./hide.mjs";
import { mask } from "./read.mjs";

// ------------------------------------------------------------------------------------------------ what a text shows

const src = (list) => new RegExp(list.map((x) => (typeof x === "string" ? x : x.source)).join("|"));
const PERSON = "(?:Auth|Admin|Session|Login|LoggedIn|SignedIn|Role|Permission|Member|Owner|Access|Staff|Caller|Identity|Jwt|JWT|Bearer|IdToken|AccessToken|AuthToken|Principal|Operator)s?(?![a-z])";
const ACCOUNT = "(?:User|Account|Customer|Merchant|Seller|Editor|Viewer|Tenant|Workspace|Team|Org|Organization)s?(?![a-z])";

/** What a session holds, or is asked, that says nothing of who somebody is: a cart, a language. */
export const IN_SESSION = "cart\\w*|basket|bag|wishlist|lang|language|locale|theme|flash|csrf\\w*|xsrf\\w*|next|returnTo|return_to|redirect\\w*|currency|recent\\w*|messages|views?|visits?|count\\w*|hits|step|draft|coupon|state|nonce|oauth\\w*|code_?verifier|captcha|regenerate|save|reload|touch|destroy|cookie|reset|clear|flush|modified|permanent";
/** FastAPI: a dependency named after a person or a check, wherever it is written: `Depends(current_staff)`. */
export const DEPENDS = /\b(?:Depends|Security)\(\s*(?:\w+\.)?(?!\w*(?:_service|_repo|_repository|_store|_crud|_client|_dao|_manager|_db|_session|_settings|Service|Repository)\b)\w*(?:current|auth(?!or)|user|admin|staff|login|signed|token|require|verify|role|permission|member|owner|principal|api_?key|account)\w*/;

/**
 * What says who is asking, the surest first: a check by its name (a library's, or the project's own, which are always
 * named like this), the request's own user or sign-in, an answer that turns somebody away.
 */
const WHO = [
  src([
    /\b(?:getServerSession|getServerAuthSession|unstable_getServerSession|getIronSession|getSession\w{0,30}|getAuth\w{0,20}|getUser|getUserFrom\w{1,30}|getUserId|getUserIdFrom\w{1,30}|getClaims|getCurrent[A-Z]\w{0,30}|_?get_(?:current|session|auth|optional|active|authed|signed)_\w{1,40}|currentUser|current_user\w{0,20}|currentSession|validateRequest|jwtVerify|verifyIdToken|getUserIdentity|getLoggedIn\w{0,20}|loadSession|readSession|resolveSession|sessionFrom\w{0,20}|userFrom\w{0,20}|isAuthenticated|isLoggedIn|isSignedIn|isAuthed|is_authenticated|is_staff|is_superuser|login_required|permission_required|user_passes_test|staff_member_required|jwt_required|token_required|auth_required|admin_required|permission_classes|authentication_classes|LoginRequiredMixin|PermissionRequiredMixin|UserPassesTestMixin|IsAuthenticated|IsAdminUser|HTTPBearer|OAuth2PasswordBearer|HTTPAuthorizationCredentials|authenticate_(?!by\b)\w{1,30}|load_and_authorize_resource|requireAuth\w{0,20}|withAuth\w{0,20})\b/,
    String.raw`\b(?:require|ensure|assert|must|verify|protect|guard|authori[sz]e|authenticate|need|Require|Ensure|Verify|Authori[sz]e|Authenticate)(?=[A-Z])\w{0,24}?(?:${PERSON}|${ACCOUNT})\w{0,24}\s*\(`,
    String.raw`\b(?:check|validate|with|is|has|can|Check|Validate|With|Is|Has)(?=[A-Z])(?!\w*(?:Error|Limits?)\b)\w{0,24}?${PERSON}\w{0,24}\s*\(`,
    /\b_?(?!authorize_access_token)(?:require|ensure|assert|verify|protect|authorize|authorise|authenticate(?!_by\b)|need)_(?:\w{0,30}_)?(?:auth(?!or(?:s|ed)?\b)|user|admin|session|login|role|permission|member|owner|access|account|staff|jwt|bearer|token|caller|store)\w{0,24}\s*\(/,
    /\b_?(?!\w*_(?:error|limits?)\b)(?:check|validate|is|has)_(?:\w{0,30}_)?(?:auth(?!or(?:s|ed)?\b)|admin|session|login|logged|role|permission|member|owner|access|staff|jwt|bearer|caller)\w{0,24}\s*\(/,
    /\b(?:authori[sz]ed?|authenticated?|authed|auth|requireRole|checkAuth|protect|authGuard|assertCan|permitted|can[A-Z]\w{1,30})\s*\(\s*(?:\)|(?:await\s+)?(?:req|request|c|ctx|context|event|headers|_?user|session|env)\b)/,
    // FastAPI: `me: CurrentUser`, `user: UserDep`
    /:\s*(?:\w{0,20}(?:Current|Authed|Active|LoggedIn|Admin)\w{0,20}User\w{0,10}|\w{0,20}User(?:Dep|Dependency))\b/,
    DEPENDS,
    // next-auth's own look at the visitor's cookie: `await getToken({ req })`
    /\bgetToken\s*\(\s*(?:\{|req\b|request\b)/,
    /\bauth\.(?:protect|currentUser|getUser(?:OrFail)?|verify\w{0,20}|user|uid|api\.getSession|role)\b|\bclerkClient\b|\bauthenticate\.(?:admin|public)\b|\bpassport\.authenticate\b|\bAuth::(?:user|id|check|guard)\b|\bbouncer\b[^;\n]{0,60}\.authorize\b|\bGate::|\$this->authorize\b|->user\(\)/,
  ]),
  src([
    new RegExp(String.raw`\b(?:req|request|ctx|context|c|event|locals|g|self\.request|info\.context|socket|opts\.ctx)(?:\?|!)?\.(?:var\.|state\.|locals\.|data\.)?(?:user|session|auth|userId|user_id|currentUser|current_user|identity|viewer|account|admin|uid|principal)\b(?!(?:\.\w{1,40}|\[[^\]\n]{1,40}\]){0,3}\s*=(?![=>]))(?!\??\.(?:${IN_SESSION})\b|(?:\?\.)?\[["'](?:${IN_SESSION})["'])`),
    new RegExp(String.raw`\bsession(?:\?|!)?\.user\b|!\s*session\b|\bsession\s*(?:is\s+None|==\s*null|===?\s*null)|\bsession\[["':](?!(?:${IN_SESSION})\b|[^\]\n]{0,60}\]\s*=(?![=>]))|\bsession\.get\(\s*["'](?!(?:${IN_SESSION})\b)|\bc\.get\(\s*["'](?:user|session|auth|userId|uid|account)`),
    /[hH]eaders?(?:\(\))?\)?\s*(?:\.\s*get\s*\(\s*|\(\s*|\[\s*|\.)["'`]?(?:[aA]uthorization|AUTHORIZATION|x-api-key|X-Api-Key|X-API-Key|x-admin[\w-]*|x-auth[\w-]*|HTTP_AUTHORIZATION)\b(?!["'`]?\]?\s*=[^=])/,
    /\bauthorization\s*:\s*[\w[\]| .]{1,40}=\s*Header\b/,
    /[cC]ookies?(?:\(\))?\)?\s*(?:\.\s*(?:get|has)\s*\(\s*|\[\s*|\.|\.\s*signed\[)["'`:]?\w{0,30}(?:session|token|auth|jwt|sid|admin|SESSION|TOKEN|AUTH|JWT|ADMIN|Session|Token|Auth)/,
  ]),
  /\bstatus(?:_?[cC]ode)?\s*(?:[:=]|\()\s*(?:40[13]\b|(?:status\.)?HTTP_40[13](?!\d))|\bHTTPException\s*\(\s*(?:status\.)?HTTP_40[13](?!\d)|\b(?:error|abort|HTTPException|json|fail|text|send|sendStatus|jsonError|createError|Response|reply|\w{0,20}Error)\s*\([^()\n]{0,160}\b40[13]\b|\b(?:UNAUTHORIZED|FORBIDDEN|UNAUTHENTICATED|StatusUnauthorized|StatusForbidden|AbortWithStatus|unauthorized)\b|\bUnauthori[sz]ed\b|\bForbidden\b|\b[nN]ot (?:signed|logged) in\b|\b[Ss]ign in (?:first|to)\b|\bNot authenticated\b/,
];
const EACH_WHO = WHO.map((re) => new RegExp(re.source, "g"));
/** The best sign of a check in a text: { rank, text }, or null. `isNone(at, name)`: a name that only looks like one. */
function whoIn(text, isNone = () => false) {
  for (let rank = 0; rank < WHO.length; rank++) {
    let n = 0;
    for (const m of text.matchAll(EACH_WHO[rank])) {
      if (n++ > 200 || rank > 0 || !isNone(m.index, m[0])) return { rank, text: said(m[0], rank) };
    }
  }
  return null;
}

/** Who somebody can be, in the name of a thing: `getCurrentCustomer`, and not `getCurrentWeek`. */
const SOMEONE = /(?:user|customer|member|admin|staff|account|session|principal|identity|employee|person|profile|token|superuser|owner|org(?:ani[sz]ation)?|tenant|viewer|patient|student|teacher|driver|merchant|seller|company|workspace|team|auth(?!or)|claims?|player|author|operator|agent|client|host|doctor|store|shop|uid|email|id|role|permissions?|subscriber|partner|vendor|instructor|manager|clinic|actor|caller|visitor)(?:$|_|(?=[A-Z])|(?<=\w)(?:id|data|info|context|record|details)$)/i;
/** What says that a function looks at who is asking. */
const LOOKS = /cookie|session|token|\bauth(?!or)|Auth(?!or)|jwt|JWT|bearer|[hH]eader|HEADER|credential|getStore\b|current_?[uU]ser|principal|claims|(?<!\b(?:prisma|db|tx|trx|database|knex))\.user\b(?!\s*\.\s*(?:find|create|update|delete|count|upsert|aggregate|group))/;
/**
 * A name that says nothing of who is asking: `getUser(req.params.id)` is a look into the database, `getCurrentWeek()` a
 * date. The project's own function is read; of another one its arguments say it.
 */
function onlyLooksUp(x, u, at, found) {
  const name = /^[\w$]+/.exec(found)?.[0] ?? "";
  const open = at + name.length + (/^\s*/.exec(u.bare.slice(at + name.length, at + name.length + 8))?.[0].length ?? 0);
  if (!name || u.bare.slice(at, at + name.length) !== name) return false;
  // Django: `authenticate(request, username=..., password=...)` takes a password
  if (name === "authenticate" && /\.py$/.test(u.file) && /\b(?:password|username|email)\b/.test(u.code.slice(open, open + 300))) return true;
  const getter = /^_?get(?=[A-Z_])/.test(name) || name === "validateRequest";
  if (/^_?get(?:Current(?=[A-Z])|_(?:current|active|session|signed|authed|auth)_)/.test(name) && !SOMEONE.test(name.replace(/^_?get(?:Current|_[a-z]+_)/, "").replace(/(?:s|_list|_count)$/, "?"))) return true;
  if (u.bare[open] !== "(" || u.pair[open] < 0) return false;
  const before = u.bare.slice(Math.max(0, at - 60), at);
  if (/\bauth(?:\(\))?\s*\??\.\s*(?:api\s*\.\s*)?$/.test(before)) return false;
  const args = u.code.slice(open + 1, Math.min(u.pair[open], open + 400));
  const of = /(?:^|[^\w$.])(?:(this|self|\$this)\s*(?:\.|->)\s*)?(?:([A-Za-z_$][\w$]*)\s*(?:\??\.|->|::)\s*)?$/.exec(before);
  const fn = !of ? null : of[1] && of[2] ? held(x, u, of[2], name) : of[1] ? methodOf(u, name) : of[2] ? member(x, u, of[2], name) : lookup(x, u, name);
  if (fn && !(fn.from <= at && fn.to >= at)) {
    const near = called(x, fn.u, fn.from, fn.to).slice(0, 12);
    const text = noKeys([fn, ...near, ...near.flatMap((g) => called(x, g.u, g.from, g.to).slice(0, 6))].map((g) => g.u.code.slice(g.from, Math.min(g.to, g.from + 6000))).join("\n"));
    // (a yoga class is a session too)
    if (LOOKS.test(/^getSession(?:s|By)/.test(name) ? text.replace(/sessions?/gi, "") : text)) return false;
    return getter || !REFUSES.test(text);
  }
  // (`validateRequest(orderSchema, req.body)` looks at the order, `validateRequest()` at the session)
  if (!/^(?:get(?:User\w*|Session\w*|Auth\w*)|validateRequest)$/.test(name) || !args.trim()) return false;
  if (/session|token|cookie|header|jwt|auth|bearer|credential|options|config|request\b|\breq\s*[,)}]|\breq$/i.test(args)) return false;
  return /\b\w*(?:[iI]d|ID|[eE]mail|[sS]lug|[nN]ame|[hH]andle)\b|\b(?:params|query|body)\b|\bParam\(/.test(args) || !/\b(?:ctx|context|c|event|e|r)\b/.test(args);
}

/** A string of any of the languages, to its end or to the end of the text; and a pattern (`/["']/`), which may hold a quote. */
const STRINGS = /("""|''')[\s\S]*?(?:\1|$)|(["'`])(?:\\[\s\S]|(?!\2)[^\\])*(?:\2|$)|(?<![\w$)\]]\s{0,3})\/(?![*/ ])(?:\\.|\[(?:\\.|[^\]\\\n]){1,200}\]|[^/\\\n[]){1,300}\//g;
/**
 * A piece of the project's code as it stands in a reason: on one line, without the text of its strings, since any of
 * them may be a key (`key != "[hidden]"`), and cut to `most` only after that.
 */
export const asShown = (text, most = 60) => hide(String(text ?? "").trim().slice(0, 600).replace(STRINGS, (all, three, one) => ((q) => (q && all.length > 2 * q.length ? `${q}[hidden]${q}` : all))(three ?? one)).replace(/\s+/g, " ")).slice(0, most);
/** The same of a place in a file, which may begin or end inside a string. */
export const shownAt = (u, from, to, most = 60) => {
  let out = "";
  for (let k = from, inside = false; k < to; k++) {
    const text = u.bare[k] !== u.code[k];
    if (!text) out += u.code[k];
    else if (!inside) out += "[hidden]";
    inside = text;
  }
  return hide(out.replace(/\[hidden\](?:\s+\[hidden\])+/g, "[hidden]").replace(/\s+/g, " ").trim()).slice(0, most);
};

/** The readable part of what a check was seen by: `requireAdminUser(` -> `requireAdminUser`. */
function said(t, rank) {
  if (rank === 2) return "an answer that turns people away";
  if (/uthorization|AUTHORIZATION/.test(t)) return "the authorization header";
  if (/^[hH]eader/.test(t)) return "a header";
  if (/^[cC]ookie/.test(t)) return "a cookie";
  if (rank === 1 && /\.get\(|\[|^!|\s/.test(t)) return /session/i.test(t) ? "the visitor's session" : "the request's own user";
  return (rank === 1 ? t : t.replace(/\([\s\S]*$/, "")).replace(/[\s([{"'`:=]+$/g, "").replace(/\s+/g, " ").slice(0, 60);
}

const ENV_SECRET = /(?:process\.env|\benv|Deno\.env\.get\(["']|os\.environ\S{0,8}|getenv\(["'])[.[]?["']?\w{0,40}(?:SECRET|TOKEN|KEY|PASSWORD)\w{0,20}["'\])]{0,3}/;
/** A secret of the app's own is compared with something: `header === env.X`, `timingSafeEqual(a, KEY)` with `KEY = env.X`. */
function comparesSecret(text) {
  if (!ENV_SECRET.test(text)) return false;
  const held = [...text.matchAll(new RegExp(`\\b(?:const|let|var)?\\s*([A-Za-z_]\\w{0,40})\\s*(?::[^=\\n]{1,40})?=\\s*${ENV_SECRET.source}`, "g"))].map((m) => m[1]);
  const one = `(?:${[ENV_SECRET.source, ...new Set(held.map((n) => `\\b${n}\\b`))].join("|")})`;
  return new RegExp(`[!=]==?\\s*(?:\`[^\`$\\n]{0,20}\\$\\{\\s*)?${one}|${one}!?\\s*[!=]==?(?!=)\\s*(?!\\s|null|undefined|None|["'\`]{2})|(?:[eE]qual|[cC]ompare|[vV]erif|[mM]atch)\\w*\\s*\\([^\\n]{0,120}?${one}`).test(text);
}

/** What turns a request away. A middleware that only notes who it is checks nothing by itself. */
export const REFUSES = /\b40[13]\b|[Uu]nauthori[sz]ed|UNAUTHORIZED|[Ff]orbidden|FORBIDDEN|UNAUTHENTICATED|\bredirect\w*\s*\(|\bthrow\b|\braise\b|\babort\b|\.protect\s*\(|redirectToSignIn|Status(?:Unauthorized|Forbidden)|\bNextResponse\.rewrite\b|login_url|\bhttp\.Redirect\b/;
/** What speaks of a signature that came with a request. Whether it is checked is another question (`signs`). */
const SIGNATURE = /[cC]onstructEvent|construct_event|\bvalidateEvent\s?\(|\bparse(?:ThinEvent|EventNotification)\s?\(|\.(?:verify|unwrap)\s?\([^()\n]{0,80}\bheaders\b|\bparseBody\b[^;\n]{0,160}(?:secret|Secret|SECRET)|\b(?:webhook|linebot|bot)\.ParseRequest\s?\(|\b[sS]vix\b|\bSlack::Events::Request\b|\bWebhookEvent\s?\.\s?verify|(?<![\w$])(?:New)?(?:Webhook|Signature)?Verifier\s?\(|\b(?:ValidatePayload|VerifyInteraction)\s?\(|webhooks?\.(?:unwrap|unmarshal|validate|verify\w{0,20}|constructEvent\w{0,10})|\b(?:authenticate|twilio)\.webhook\s*\(|\bWebhooks?\s*\(|(?:verify|validate|check|is|[Vv]erify|[Vv]alidate)\w{0,20}(?:Signature|Webhook|Hmac|HMAC)\w{0,20}\s*\(|_signature\b[?!]?|verifyKey(?:Middleware)?\s*\(|detached\.verify|createVerify|openssl_verify|RequestValidator|is_valid_request|\bcreateHmac\b|hmac\.(?:new|compare_digest|New|Equal)|hash_hmac|OpenSSL::HMAC|timingSafeEqual|secure_compare|hash_equals|crypto\.subtle\.verify|[xX]-[\w-]{0,30}[sS]ignature|["'`][\w-]{0,40}[-_](?:signature|Signature|SIGNATURE|hmac|Hmac|HMAC|sig|SIG)[\w-]{0,30}["'`]/;
/** The caller must know something only the app and its timer know. */
export const SECRET = /\b(?:CRON|JOB|INTERNAL|WORKER|TASK|SCHEDULER|SYNC|WEBHOOK|ADMIN|REVALIDAT\w{0,10})_?\w{0,20}(?:SECRET|TOKEN|KEY|PASSWORD)\b|[!=]==?\s*(?:`Bearer \$\{)?(?:process\.env|env|c\.env|config|settings|Deno\.env)\b[.\w]{0,30}\(?["']?\w{0,40}(?:SECRET|TOKEN|PASSWORD|secret|Secret)|[xX]-(?:cron|vercel-cron|internal|job|worker|scheduler|appengine-cron)[\w-]{0,30}|\b(?:is|verify|assert|require|check|authorize|validate)\w{0,20}(?:Cron|Secret|Internal|Scheduler)\w{0,20}\s*\(|verifySignatureAppRouter|\bqstash\b|Receiver\s*\(\s*\{/;
/**
 * What counts tries: `rateLimit({ windowMs, limit })`, `config: { rateLimit: { max: 5 } }`, `@limiter.limit("5/minute")`.
 * Not `rateLimit: false`, which takes a limit off, and not what another service says of its own: `octokit.rest.rateLimit.get()`,
 * `"rateLimitExceeded"`, `rateLimitLeft`, `except openai.RateLimitError`.
 */
export const LIMIT = /(?:rate[-_ ][lL]imit|Rate[-_ ][lL]imit|ratelimit|RateLimit(?!Error\b(?!\s{0,3}\()))(?!["']?\s{0,3}:\s{0,3}(?:false|null)\b)|\brateLimit(?!(?:Exceeded|Left|Remaining|Reset|Error)\b)\w{0,30}(?:\s{0,3}\(|\s{0,3}\.\s{0,3}(?:check|limit|consume|hit|take|allow|try|use)\w{0,12}\s{0,3}\(|["']?\s{0,3}:\s{0,3}(?:[{[\d]|true\b)|\s{0,9}$)|\b(?:preHandler|onRequest|preValidation|middlewares?|before|use)\b\W{1,8}rateLimit\b|[lL]imiter\b|throttl|Throttl|[tT]oo[-_ ]?[mM]any|(?<![!=]=\s{0,3})\b429\b|slow_?[dD]own|\bquota|Quota|cool_?[dD]own|(?:max|MAX|failed|Failed|login|Login|LOGIN|try|count)_?\w{0,12}(?:[aA]ttempts|ATTEMPTS)\b|\b[aA]ttempts\s*(?:[<>]|\+[+=])|lockout|\bcredits?\b|[cC]redit(?:s|Balance|Account)|[bB]udget|[uU]sage(?:Limit|Cap|Count)|daily_?(?:cap|limit|max)|DAILY_|MAX_PER_|PER_(?:DAY|HOUR|MINUTE|IP)|perMinute|perDay|perHour|\bipGuard\b|\barcjet\b|slowapi|\.take\s*\(\s*(?:ip|key)|\b_?count\b(?:\.\w+|\(\))?\s*(?:>=?|<)\s*(?:[A-Z][A-Z\d]*_[A-Z\d_]+|MAX\w*)\b/;
export const CAPTCHA = /turnstile|recaptcha|hcaptcha|captcha|siteverify|checkBotId|\bbotid\b|\bhoneypot\b/i;
export const CHECKS = /\b(?:z|zod|v|yup|joi|Joi|s|t)\.(?:object|strictObject|string|Object|enum)\s*\(|\.(?:safeParse|parseAsync|safeParseAsync|validateSync|validateAsync|validate|assert)\s*\(|(?:[sS]chema|Body|Input|Payload|Query|Params)\.parse\s*\(|\b(?:zValidator|vValidator|validator|validateBody|parseBody|readValidatedBody|getValidatedQuery|validateWith|readJson)\s*\(\s*(?:["'`]json|["'`]form|[\w.]{1,30},\s*[\w.]*[A-Z])|\bis_valid\s*\(|\bcleaned_data\b|->validate\w*\(|ShouldBind\w*|BindJSON|params\.(?:require|permit)|\bstrong_params\b|\bPydantic\b|createInsertSchema|\bvalidationResult\s*\(/;
const TAKES = {
  body: /\b(?:req|request|event|ctx|context|c\.req|ctx\.request)\.(?:json|formData|text|body|rawBody|parseBody|arrayBuffer|blob)\b|\brequest\.(?:form|get_json|data|POST)\b|\b(?:readBody|readValidatedBody|readRawBody|readFormData|readMultipartFormData|readJson\w{0,10})\s*[(<]|\bformData\.get|\breq\.valid\(\s*["'](?:json|form)|\$_POST|\$request->|\bparams\[|ShouldBind|BindJSON|r\.Body|PostForm|FormValue/,
  query: /[sS]earchParams\b|\b(?:req|request|c\.req|event|ctx)\.(?:query|queryStringParameters|query_params|args|GET)\b|\bgetQuery\s*\(|\$_GET|\.Query\(|URL\.Query\(\)|readQuery\s*\(/,
  headers: /\b(?:req|request|c\.req|event|ctx|context)\.(?:headers?|get)\s*(?:\(|\[|\.(?:get\s*\(|\w))|\bawait\s+headers\(\)|\bgetHeader\w{0,10}\s*\(|\bgetRequestHeader\w{0,10}\s*\(|\$_SERVER\[["']HTTP_|Header\.Get\(|GetHeader\(|request\.headers/,
  file: /\binstanceof\s+File\b|\bas\s+File\b|\bmulter\b|\bupload\.(?:single|array|fields|any)\s*\(|\breq\.files?\b|\brequest\.files\b|\brequest\.FILES\b|\bUploadFile\b|readMultipartFormData|\bformidable\b|\bbusboy\b|->file\(|\$_FILES|FormFile\(|params\[:file\]/,
};
/** TypeORM in a class: `this.tasks.delete(id)`, with `tasks: Repository<Task>`. */
const REPOSITORY = /\bthis\.\w+\.(?:delete|softDelete|remove)\s*\(\s*[^)\s]/;
export const DOES = {
  reads: /\.(?:findMany|findUnique|findUniqueOrThrow|findFirst|findFirstOrThrow|findOne|findById|find_one|find_by|aggregate|getDocs|getDoc|fetchall|fetchone|scalars?|first|all|maybeSingle|single|select)\s*\(|\bSELECT\s|\bgetDocs?\s*\(|\.objects\.(?:get|filter|all)\s*\(|\.query\s*\(|\bsession\.execute\s*\(|::(?:find|where|all)\s*\(|\b(?:readFile|readFileSync|createReadStream|sendFile|send_file|FileResponse|send_from_directory)\s*\(|\bGetObjectCommand\b|\b\w{0,30}(?:BUCKET|bucket|R2)\.get\s*\(|\.storage\s*\.from\s*\(|\bopen\s*\([^()\n]{1,80},\s*["']rb?["']/,
  writes: /\bINSERT\s+(?:OR\s+\w+\s+)?INTO\b|\bUPDATE\s+[\w".`]{1,60}\s+SET\b|\.(?:createMany|createManyAndReturn|upsert|insertOne|insertMany|insert_one|updateOne|updateMany|update_one|findByIdAndUpdate|findOneAndUpdate|find_one_and_update|bulkWrite|insert|(?<!\b(?:ctx|context|canvas|c2d|g2d|gfx)\.)save|setDoc|patch)\s*\(|\b(?:prisma|db|tx|trx|database|ctx\.db|supabase|[A-Z]\w{1,40})(?:\.\w{1,40}){0,2}\.(?:create|update|insert)\s*\(\s*(?:\{|[a-z]\w{0,40}\s*[,)])|\bupdate\s*\(\s*\{|\)\s*\.update\s*\(|\.doc\s*\([^()\n]{0,120}\)\s*\.set\s*\(|\b(?:setDoc|addDoc|updateDoc)\s*\(|\.objects\.create\s*\(|\bdb\.(?:session\.)?(?:add|commit|put|replace)\s*\(|\bsession\.(?:add|commit)\s*\(|::(?:create|updateOrCreate|firstOrCreate)\s*\(|->(?:save|update)\s*\(|\.kv\.(?:set|put)\s*\(|\bredis\.(?:set|hset|lpush|incr)\w{0,8}\s*\(/,
  deletes: /\bDELETE\s+FROM\b|\.(?:deleteMany|deleteOne|delete_one|delete_many|findByIdAndDelete|findOneAndDelete|findByIdAndRemove|find_one_and_delete)\s*\(|\bdeleteDoc\s*\(|\.delete\s*\(\s*\{\s*(?:where|data)\b|\.from\s*\([^()\n]{1,80}\)\s*\.delete\s*\(|\b(?:db|tx|trx|database|drizzle|ctx\.db|conn|session)\s*\.\s*delete\s*\(|(?:\.doc\s*\([^()\n]{0,120}\)\s*|(?<![\w$.])[a-z]\w{0,40})\.delete\s*\(\s*\)|\bsession\.delete\s*\(|\.destroy\s*\(\s*\{\s*where|\.(?:filter|filter_by|objects\.get|get_object_or_404)\s*\([^()\n]{0,120}\)\s*\.delete\s*\(|::destroy\s*\(|->(?:delete|forceDelete)\s*\(|\bDelete(?:Object|Item)Command\b|\.destroy!?$/m,
  pays: /\bstripe\b[^;\n]{0,40}\.\w+\.create\b|\bstripe\.\w{1,40}\.|checkout\.sessions|paymentIntents|refunds\.create|transfers\.create|payouts\.create|\bpaypal\b|lemonsqueezy|@paddle|razorpay|braintree|mollie|\bStripe\s*\(/i,
  sends: /\bresend\b[\w.()!]{0,40}\.(?:emails|batch)\.(?:send|create)|\.sendMail\s*\(|\bsgMail\.|@sendgrid|api\.(?:sendgrid|resend|postmarkapp|brevo|mailgun|mailjet|mailchannels|telnyx|loops)\.|\.sendEmail\s*\(|SendEmailCommand|SendRawEmailCommand|mailgun\.|\.messages\.create\s*\(\s*\{[^{}]{0,300}\bto\s*:|\.calls\.create\s*\(|api\.twilio\.com|smtplib|\bsend_mail\s*\(|\bMail::(?:to|send)|\bPublishCommand\b|exp\.host\/--\/api\/v2\/push|\bEMAIL\.send\s*\(|\.deliver_(?:now|later)\b|webpush\.sendNotification/,
  model: /\b(?:generateText|streamText|generateObject|streamObject|embedMany|experimental_generateImage|generateImage|generateSpeech|streamUI)\s*\(\s*\{|\.chat\.completions\.(?:create|parse|stream)|\bopenai\.\w[\w.]{0,40}\.(?:create|generate|edit|parse|stream)\s*\(|\.create(?:ChatCompletion|Completion|Image)\s*\(|\.responses\.(?:create|parse|stream)\s*\(|\.messages\.(?:create|stream)\s*\(\s*\{[^{}]{0,200}\bmodel\s*:|\.messages\.create\s*\(\s*model|api\.(?:openai|anthropic|groq|mistral|together|deepseek|perplexity|x|elevenlabs|replicate|cohere|deepgram|stability|fireworks)\.(?:com|ai|xyz)|generativelanguage\.googleapis|aiplatform\.googleapis|openrouter\.ai|gateway\.ai\.cloudflare|ai\.gateway\.lovable|\.generateContent(?:Stream)?\s*\(|\.generate_content\s*\(|\breplicate\.(?:run|predictions)|\bfal\.(?:run|subscribe|queue)|\bInvokeModel\w{0,30}Command|\benv\.AI\.run\s*\(|\bAI\.run\s*\(\s*["'`]@cf/,
  // (files it writes, takes in or deletes; one it only reads is under `reads`)
  files: /\b(?:writeFile|writeFileSync|appendFile|appendFileSync|createWriteStream|unlink|unlinkSync|move_uploaded_file)\s*\(|\bPutObjectCommand\b|\.storage\s*\.from\s*\([^()\n]{0,120}\)\s*\.(?:upload|update|remove|move|copy|createSignedUploadUrl)\s*\(|\b\w{0,30}(?:BUCKET|bucket|R2)\.(?:put|delete)\s*\(|\bStorage::(?:put|append|delete|move|disk)|\bopen\s*\([^()\n]{1,80},\s*["'][wax]b?\+?["']/,
  runs: /\b(?:execSync|execFile|execFileSync|spawn|spawnSync)\s*\(|\bchild_process\b|(?<![\w$.])(?:exec|eval)\s*\(|\bnew\s+Function\s*\(|\bvm\.run\w{0,20}\s*\(|\bsubprocess\.\w{1,20}\s*\(|\bos\.system\s*\(|shell_exec\s*\(/,
};
/** The database is asked with the visitor's own session: its row rules decide. */
const ROW_RULES = /\bcreate(?:Server|RouteHandler|ServerAction|ServerComponent|PagesServer|PagesRouteHandler)Client\s*[(<]|\bserverSupabaseClient\s*\(|\blocals\.supabase\b|\bconvexAuth\b/;
export const SERVICE = /SERVICE_ROLE|service_role|serviceRole|SUPABASE_SECRET|supabaseAdmin/;
/** A link that carries its own key: whoever has it may use it. */
export const LINK_KEY = /[sS]earchParams\.get\(\s*["'](?:token|code|key|sig|signature|secret|hash|t|k)["']|\bquery\.(?:token|code|key|sig|secret)\b|\b(?:const|let)\s*\{[^{}]{0,200}\b(?:token|code|secret|inviteCode|accessKey|shareToken)\b[^{}]{0,200}\}\s*(?::[^=\n]{0,80})?=[^;\n]{0,80}\b(?:req(?:uest)?|params|query|body|searchParams|input|props|data|args|event|ctx|c|form\w*|read\w+|get(?:Validated)?(?:Query|RouterParams?))\b|\bparams\.(?:token|code|key|secret|hash)\b/;
/** What somebody typed, and what is kept of it: the two that a check of a password holds against each other. */
const [TYPED, KEPT] = ["[pP]assw|PASSW|[pP]wd|[pP]lain", "[hH]ash|HASH|[dD]igest|[eE]ncrypted|[sS]tored|\\.\\s{0,3}p(?:assw|wd|w\\b)|\\[[\"']p(?:assw|wd)"].map((w) => `\\s{0,40}(?:[^(),;]{0,60}(?:${w})[^(),;]{0,60}(?:\\([^()]{0,40}\\)\\s{0,20})?|[\\w.]{1,20}\\([^(),;]{0,40}(?:${w})[^(),;]{0,40}\\)\\s{0,20})`);
/**
 * A password is looked at: `bcrypt.compare(...)`, `pwd.verify(form.password, user.password_hash)`. Not how strong it is,
 * whether a file came whole, or a link to set a new one: `passwordPolicy.verify(password)`, `hash.verify(file, sum)`.
 */
const PASSWORD = new RegExp(`\\b(?:bcrypt|bcryptjs|argon2)\\w{0,10}\\.(?:compare|compareSync|verify|checkpw)\\s*\\(|\\bcheck_password(?:_hash)?\\s*\\(|\\b(?:verify_password|verifyPassword|comparePassword\\w{0,8}|compare_password|checkPassword|passwordMatches|password_verify)\\s*\\(|(?<!(?:[pP]olicy|[sS]trength|[rR]ules?|[rR]eset|[tT]oken|[kK]eys?|[pP]wned|[bB]reach(?:es)?)\\w{0,12})\\.verify(?:_and_update|Sync)?\\s*\\((?:${TYPED},${KEPT}|${KEPT},${TYPED})[,)]|\\bpassword\\s*[!=]==?\\s*(?:user|row|account)\\b|(?:user|row|account)\\.password\\s*[!=]==?\\s*password\\b`);

/** Doors that are open on purpose in most apps. */
export const ON_PURPOSE = /(?:^|[/._-])(?:cart|basket|checkout|newsletter|subscribe|unsubscribe|contact|search|suggest(?:ion)?|sign-?up|register|registration|sign-?in|login|log-in|logout|log-out|sign-?out|forgot|reset|password|verify|verification|confirm|callback|oauth|magic|magic-?link|otp|nextauth|waitlist|feedback|track|tracking|event|analytic|collect|beacon|telemetry|metric|log|health|healthz|status|ping|webhook|hook|og|sitemap|robots|feed|rss|manifest|csp|csp-?report|report|vote|like|share|embed|public|widget|demo|preview|lead|quote|survey|rsvp|poll|session|visitor|guest|consent|invite|invitation|redeem|claim|portal|shipping|availability|booking|download|revalidate|refresh)(?:e?s)?(?:$|[/._-])|\/tokens?\/?$/i;
/** The same for a door that changes or deletes one record: fewer things are meant to be changed by anyone. */
export const OPEN_CHANGE = /(?:^|[/._-])(?:cart|basket|checkout|newsletter|subscribe|subscription|subscriber|unsubscribe|sign-?up|register|registration|sign-?in|login|log-in|logout|log-out|sign-?out|forgot|reset|password|verify|verification|confirm|callback|oauth|magic|magic-?link|otp|nextauth|waitlist|feedback|track|tracking|analytic|collect|beacon|telemetry|metric|webhook|hook|vote|like|share|reaction|view|visit|click|impression|seen|rsvp|poll|session|visitor|guest|consent|preference|cookie|invite|invitation|redeem|claim|booking|quiz|game|room|revalidate|refresh)(?:e?s)?(?:$|[/._-])|\/tokens?\/?$/i;
export const CRON_WAY = /(?:^|\/)(?:cron|crons|cron-?jobs?|jobs?|scheduled)(?:\/|$)/i;
export const HOOK_WAY = /(?:^|[/_-])(?:webhooks?|hooks?)(?:$|[/_-])/i;
/** web.mjs (admin-open) already names an unchecked route of these frameworks under one of these: not said twice. */
export const ADMIN_OPEN = /(?:^|\/)(?:admin|internal|backoffice|staff|debug)(?:\/|$)/i;
/** A copy somebody kept: its routes are the live ones once more. */
export const COPY = /(?:^|\/)(?:_?backups?|archives?|\.history)\//i;
/** Folders whose code is not what a visitor of the app meets. */
export const NOT_LIVE = /(?:^|\/)(?:demos?|samples?|playgrounds?|starters?|boilerplates?|templates?|compat|mocks?|sandbox(?:es)?|research|prototypes?|archives?|legacy|deprecated|unused|backups?|experiments?)\//i;

export const kebab = (s) => s.replace(/([a-z\d])([A-Z])/g, "$1-$2");

// ------------------------------------------------------------------------------------------------ one file

export const JS = /\.(?:[cm]?[jt]sx?|vue|svelte|astro)$/i;

/** Python and Ruby: comments out, and the insides of strings out of `bare`. A text that stands by itself is a comment. */
function maskHash(text) {
  const code = text.split("");
  const bare = text.split("");
  const blank = (arr, i) => {
    if (arr[i] !== "\n") arr[i] = " ";
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === "#") {
      for (; i < text.length && text[i] !== "\n"; i++) blank(code, i), blank(bare, i);
    } else if (ch === '"' || ch === "'") {
      const three = text.startsWith(ch.repeat(3), i);
      const q = three ? ch.repeat(3) : ch;
      let j = i + q.length;
      while (j < text.length && !text.startsWith(q, j) && (three || text[j] !== "\n")) j += text[j] === "\\" ? 2 : 1;
      const doc = three && /(?:^|\n)[ \t]*$/.test(text.slice(Math.max(0, i - 80), i)) && !/[=(,]\s*$/.test(text.slice(Math.max(0, i - 80), i));
      for (let k = i + q.length; k < Math.min(j, text.length); k++) {
        blank(bare, k);
        if (doc) blank(code, k);
      }
      i = Math.min(j + q.length, text.length) - 1;
    }
  }
  return { code: code.join(""), bare: bare.join("") };
}

/** Where each bracket closes (and opens): Int32Array of positions, -1 where there is none. */
function pairsOf(bare) {
  const to = new Int32Array(bare.length).fill(-1);
  const st = [];
  // (how many of each kind are open: one that closes nothing is passed over at once)
  const many = { "(": 0, "[": 0, "{": 0 };
  for (let i = 0; i < bare.length; i++) {
    const ch = bare[i];
    if (ch === "(" || ch === "[" || ch === "{") many[ch]++, st.push(i);
    else if (ch === ")" || ch === "]" || ch === "}") {
      const want = ch === ")" ? "(" : ch === "]" ? "[" : "{";
      for (let k = many[want] ? st.pop() : -1; k >= 0; k = bare[k] === want ? -1 : st.pop()) {
        many[bare[k]]--;
        if (bare[k] === want) [to[k], to[i]] = [i, k];
      }
    }
  }
  return to;
}

/** A file as this module reads it. `x`: the reading of one repository (`read`). */
export function unit(x, file) {
  let u = x.units.get(file);
  if (!u) {
    const js = JS.test(file);
    const text = x.repo.files.get(file) ?? "";
    const f = js ? openFile(x.repo, x.repo.cache, file) : { text, ...(/\.(?:py|rb)$/.test(file) ? maskHash(text) : mask(text)) };
    u = { file, js, f, text: f.text, code: f.code, bare: f.bare, pair: null, fns: null, imports: null, own: new Map(), calls: new Map(), methods: new Map() };
    x.units.set(file, u);
  }
  u.pair ??= pairsOf(u.bare);
  return u;
}

/** How long the types at `k` are, `<User[], { id: string }>(`, or 0 when the sign is "less than". */
export function typesAt(b, k, next = /[(`]/) {
  const m = /^<(?:\{[^<>()\n]{1,200}\}(?:\[\])?|[^<>()\n;]{1,160}(?:<[^<>()\n;]{0,80}>[^<>()\n;]{0,60})?)>\s*/.exec(b.slice(k, k + 340));
  return m && next.test(b[k + m[0].length] ?? "") ? m[0].length : 0;
}

export const ARROW = /^\s*(?::\s*[\w$.<>[\]|&,\s{}"':;?]{1,300}?)?=>\s*/;
/** Where the expression at `i` ends (read.mjs exprEnd, jumping over brackets; at most 20,000 steps outside them). */
export function endOf(u, i) {
  const b = u.bare;
  // (`<T extends Row, D>(handler: Handler<T, D>): Handler<T, D> => ...`: what is after the arrow says where it ends)
  const params = u.js ? /^(?:async\s*)?(?:<[^()]{0,120}>\s*)?\(/.exec(b.slice(i, i + 140)) : null;
  const close = params ? u.pair[i + params[0].length - 1] : -1;
  const arrow = close > 0 ? ARROW.exec(b.slice(close + 1, close + 330)) : null;
  for (let k = arrow ? close + 1 + arrow[0].length : i, n = 0; k < b.length; k++) {
    if (n++ > 20_000) return k;
    const ch = b[k];
    if (ch === "(" || ch === "[" || ch === "{") {
      if (u.pair[k] < 0) return b.length;
      k = u.pair[k];
    } else if (ch === "<" && u.js && /[\w$]/.test(b[k - 1] ?? "")) k += Math.max(0, typesAt(b, k) - 1);
    else if (ch === ")" || ch === "]" || ch === "}" || ch === ";" || ch === ",") return k;
    else if (ch === "\n") {
      const before = b.slice(Math.max(i, k - 40), k).trimEnd();
      if (before && !/[=+\-*/&|?:<>,.(]$|\b(?:await|new|return|async)$/.test(before) && !/^\s*(?:[.?:+*/&|<>=]|instanceof\b|as\b|satisfies\b)/.test(b.slice(k, k + 200))) return k;
    }
  }
  return b.length;
}

/** The arguments of the call whose bracket opens at `open`: [[from, to]]. */
export function argsIn(u, open) {
  const close = u.pair[open];
  if (close < 0) return [];
  const out = [];
  let from = open + 1;
  for (let k = open + 1; k <= close; k++) {
    const ch = u.bare[k];
    if (k === close || ch === ",") {
      if (u.bare.slice(from, k).trim()) out.push([from, k]);
      from = k + 1;
    } else if ((ch === "(" || ch === "[" || ch === "{") && u.pair[k] > 0) k = u.pair[k];
    else if (ch === "<" && u.js && /[\w$]/.test(u.bare[k - 1])) k += Math.max(0, typesAt(u.bare, k, /[(`,)=|&[]/) - 1);
  }
  return out;
}

/** The body after a function's `)`: past a return type, or -1. */
export function bodyAfter(u, close) {
  const b = u.bare;
  let k = close + 1;
  while (/\s/.test(b[k] ?? "")) k++;
  if (b[k] === ":") {
    let angle = 0;
    for (k++; k < b.length; k++) {
      const ch = b[k];
      if (ch === "<") angle++;
      else if (ch === ">" && b[k - 1] !== "=") angle--;
      else if (ch === "{") {
        if (angle <= 0 && !/(?:[:|&]|=>)\s*$/.test(b.slice(Math.max(0, k - 20), k))) return k;
        if (u.pair[k] < 0) return -1;
        k = u.pair[k];
      } else if ((ch === "(" || ch === "[") && u.pair[k] > 0) k = u.pair[k];
      else if (ch === ";" || ch === ")") return -1;
    }
    return -1;
  }
  return b[k] === "{" ? k : -1;
}

/** The functions (and the values and the classes, `cls`) a file names: Map(name -> { u, name, at, from, to, params, cls }). */
export function fnsOf(u) {
  if (u.fns) return u.fns;
  const fns = (u.fns = new Map());
  const put = (name, at, from, to, params = "", start = from, cls = false) => {
    if (!fns.has(name)) fns.set(name, { u, name, at, from, to, params, start, cls });
  };
  if (/\.py$/.test(u.file)) {
    for (const m of u.bare.matchAll(/^([ \t]*)(?:async[ \t]+)?(def|class)[ \t]+(\w+)[ \t]*(\()?/gm)) {
      const open = m[4] ? m.index + m[0].length - 1 : -1;
      const sig = open >= 0 && u.pair[open] > 0 ? u.pair[open] : m.index + m[0].length;
      const to = blockEnd(u.bare, sig, m[1].length);
      put(m[3], m.index + m[1].length, m.index, to, open >= 0 ? u.code.slice(open + 1, sig) : "", m.index, m[2] === "class");
    }
    // Staff = Annotated[User, Depends(current_staff)], taken by a handler as `me: Staff`
    for (const m of u.bare.matchAll(/^([A-Z]\w*)[ \t]*(?::[^=\n]{1,60})?=[ \t]*Annotated[ \t]*(?=\[)/gm)) {
      const open = m.index + m[0].length;
      if (u.pair[open] > 0) put(m[1], m.index, m.index, u.pair[open] + 1);
    }
    return fns;
  }
  if (/\.(?:go|php)$/.test(u.file)) {
    for (const m of u.bare.matchAll(/\bfunc(?:tion)?\s+(?:\([^()\n]{0,120}\)\s*)?([A-Za-z_]\w*)\s*(?:\[[^\]\n]{0,120}\]\s*)?\(/g)) {
      const open = m.index + m[0].length - 1;
      const close = u.pair[open];
      const body = close < 0 ? -1 : u.bare.indexOf("{", close);
      if (body > 0 && u.pair[body] > 0) put(m[1], m.index, open, u.pair[body] + 1, u.code.slice(open + 1, close));
    }
    return fns;
  }
  for (const m of u.bare.matchAll(/\bfunction\s*\*?\s*([A-Za-z_$][\w$]*)\s*(?=[(<])/g)) {
    const open = u.bare.indexOf("(", m.index + m[0].length);
    const close = open < 0 ? -1 : u.pair[open];
    const body = close < 0 ? -1 : bodyAfter(u, close);
    if (body >= 0 && u.pair[body] > 0) put(m[1], m.index, open, u.pair[body] + 1, u.code.slice(open + 1, close));
  }
  for (const m of u.bare.matchAll(/(?:\b(?:const|let|var)\s+|\bexports\.)([A-Za-z_$][\w$]*)\s*(?::[^=;\n]{1,200})?=(?![=>])\s*/g)) {
    if (fns.has(m[1])) continue;
    const from = m.index + m[0].length;
    const to = endOf(u, from);
    const p = /^(?:async\s*)?(?:<[^()]{0,120}>\s*)?\(/.exec(u.bare.slice(from, from + 140));
    const open = p ? from + p[0].length - 1 : -1;
    put(m[1], m.index, from, to, open >= 0 && u.pair[open] > 0 ? u.code.slice(open + 1, u.pair[open]) : (/^(?:async\s+)?([\w$]+)\s*=>/.exec(u.bare.slice(from, from + 80))?.[1] ?? ""));
  }
  for (const m of u.bare.matchAll(/\bclass\s+([A-Za-z_$][\w$]*)[^{;\n]{0,200}\{/g)) {
    const open = m.index + m[0].length - 1;
    if (u.pair[open] > 0) put(m[1], m.index, open, u.pair[open] + 1, "", open, true);
  }
  return fns;
}

/** A statement that holds a record's owner against somebody, or finds the record by its owner: `pear.owner_id != me.id`, `filter_by(owner_id=who)`. */
const HELD_AGAINST = /[!=]==?(?!=|\s{0,9}(?:null\b|None\b|undefined\b|["'`]{2}))|\b(?:filter|filter_by|where|find\w{0,12}|get_or_404|get_object_or_404)\s{0,3}\(|\bwhere\s{0,3}:|\b(?:raise|throw|abort|assert)\b|owner_?id\b\s{1,9}(?:not\s{1,9})?in\s/i;
/**
 * A function of a class as it is written, without the owner where it is only given on: `return {"owner_id": self.owner_id}`,
 * `self.owner_id = owner_id`, `return self.owner_id is None`.
 */
function ownerHeld(u, from, to) {
  let out = "";
  let done = from;
  for (const m of u.code.slice(from, to).matchAll(/owner_?id\b/gi)) {
    const at = from + m.index;
    // the whole statement, out of the brackets it is in: `filter_by(\n  id=pear_id,\n  owner_id=who,\n)`
    // (a `{` counts as one only where it holds a value: `return { ownerId }`, not the body of a function)
    let [a, z] = [at, at + m[0].length];
    enclosing(u, at, "(");
    for (let n = 0; n < 8; n++) {
      const k = u.out[a];
      if (k <= from || u.pair[k] < 0 || (u.bare[k] === "{" && !/(?:[(,:=[?]|\breturn)\s*$/.test(u.bare.slice(Math.max(0, k - 20), k)))) break;
      [a, z] = [k, Math.max(z, u.pair[k] + 1)];
    }
    const start = Math.max(from, a - 200) + u.bare.slice(Math.max(from, a - 200), a).search(/[^;{}\n]*$/);
    const end = z + /^[^;{}\n]{0,200}/.exec(u.bare.slice(z, Math.min(to, z + 200)))[0].length;
    if (HELD_AGAINST.test(u.code.slice(start, Math.min(end, start + 2_000)))) continue;
    out += u.code.slice(done, at);
    done = at + m[0].length;
  }
  return out + u.code.slice(done, to);
}

/** A column or a field, whatever its name: `required_permission = Column(String)`, `permission: Mapped[str]`. */
const COLUMN = /^\w+\s{0,9}(?::\s{0,9}(?:Mapped|Optional|str|int|bool|float|UUID|datetime|\w{1,40}\s{0,3}\|)\b|(?::[^=\n]{0,80})?=\s{0,9}(?:\w{1,40}\.){0,3}(?:Column|mapped_column|relationship|\w{0,30}Field|ForeignKey)\s{0,3}\()/;

/**
 * What a class does, without the columns and the fields it lists: `owner_id: Mapped[int] = mapped_column(...)` and
 * `@Column() ownerId: number;` say what a record holds, and nobody is held against it. Its functions stay, without an
 * owner that they only hand on (`to_dict`, `__repr__`), and what a view asks for before them (`permission_classes = [IsOwner]`).
 */
export function doneBy({ u, from, to }) {
  const kept = [];
  if (/\.py$/.test(u.file)) {
    const indent = /^[ \t]*/.exec(u.bare.slice(from, from + 200))[0].length;
    let inner = -1;
    for (let k = u.bare.indexOf("\n", from) + 1, end; k > 0 && k < to; k = end + 1) {
      const line = /^([ \t]*)([@\w]?[^\n]{0,200})/.exec(u.bare.slice(k, k + 300));
      end = u.bare.indexOf("\n", k);
      if (end < 0 || end > to) end = to;
      if (!line[2] || line[1].length <= indent) continue;
      if (inner < 0) inner = line[1].length;
      if (line[1].length > inner) continue;
      if (/^(?:async\s+)?def\b/.test(line[2])) end = Math.min(to, blockEnd(u.bare, k, inner));
      else if (!/^@|^\w*(?:_classes|dependenc|decorator|guard|middleware|permission|require|mixin)\w*\s*[:=]/i.test(line[2]) || COLUMN.test(line[2])) continue;
      kept.push(ownerHeld(u, k, end));
    }
    return kept.join("\n");
  }
  // (`said`: the statement without what its brackets hold)
  for (let k = from + 1, start = k, said = ""; k < to; k++) {
    const ch = u.bare[k];
    if (said.length < 400) said += ch;
    if ((ch === "(" || ch === "[" || ch === "{") && u.pair[k] > k) (k = u.pair[k]), (said += u.bare[k]);
    if (ch !== ";" && ch !== "\n" && ch !== "{" && k < to - 1) continue;
    // (a decorator on a line of its own belongs to what comes after it)
    if (ch === "\n" && /^\s*(?:@[\w.]+\s*(?:\(\)\s*)?)*$/.test(said)) continue;
    if (!/^\s*(?:@[\w.]+\s*(?:\(\)\s*)?)*(?:(?:public|private|protected|readonly|declare|static|override)\s+)*[\w$]+\s*[?!]?\s*(?::[^=(){}]*)?[;}]?\s*$/.test(said)) kept.push(ownerHeld(u, start, k + 1));
    start = k + 1;
    said = "";
  }
  return kept.join("\n");
}

/** Python: where a block ends, the first line after `i` that is no deeper than `indent`. */
export function blockEnd(bare, i, indent) {
  for (let k = bare.indexOf("\n", i); k >= 0; k = bare.indexOf("\n", k + 1)) {
    const l = /^([ \t]*)(\S)/.exec(bare.slice(k + 1, k + 200));
    if (l && l[1].length <= indent && l[2] !== ")") return k;
  }
  return bare.length;
}

/** A method or a named function inside an object or a class: `remove(id) {`, `remove: async (id) => {`, `def remove(`. */
export function methodOf(u, name) {
  if (u.methods.has(name)) return u.methods.get(name);
  let out = null;
  if (u.js || /\.(?:php|go)$/.test(u.file)) {
    const n = name.replace(/\$/g, "\\$");
    for (const m of u.bare.matchAll(new RegExp(`(?<![\\w$.])${n}\\s*(?:(\\()|[:=]\\s*(?:async\\s*)?(?:function\\b[^(\\n]{0,60})?(\\()|[:=]\\s*(?:async\\s+)?[\\w$]+\\s*=>)`, "g"))) {
      const open = m[1] || m[2] ? m.index + m[0].length - 1 : -1;
      if (open < 0) {
        out = { u, name, at: m.index, from: m.index, to: endOf(u, m.index + m[0].length), params: "", start: m.index };
        break;
      }
      const close = u.pair[open];
      if (close < 0) continue;
      const arrow = /^\s*(?::[^={}\n]{1,120})?\s*=>/.exec(u.bare.slice(close + 1, close + 200));
      const body = arrow ? -1 : bodyAfter(u, close);
      if (!arrow && (body < 0 || u.pair[body] < 0)) continue;
      out = { u, name, at: m.index, from: open, to: arrow ? endOf(u, close + 1 + arrow[0].length) : u.pair[body] + 1, params: u.code.slice(open + 1, close), start: m.index };
      break;
    }
  } else out = fnsOf(u).get(name) ?? null;
  u.methods.set(name, out);
  return out;
}

/** What a file takes from others: Map(local name -> { spec, name }); name "*" is the whole module. */
export function importsIn(u) {
  if (u.imports) return u.imports;
  const out = (u.imports = new Map());
  const list = (text, spec) => {
    for (const part of text.split(",")) {
      const m = /^\s*(?:type\s+)?([\w$]+)(?:\s*(?:as|:)\s*([\w$]+))?\s*$/.exec(part);
      if (m) out.set(m[2] ?? m[1], { spec, name: m[1] });
    }
  };
  if (/\.py$/.test(u.file)) {
    for (const m of u.code.matchAll(/^[ \t]*from[ \t]+([.\w]+)[ \t]+import[ \t]+(?:\(([^()]*)\)|([^\n(]+))/gm)) list(m[2] ?? m[3], m[1]);
    for (const m of u.code.matchAll(/^[ \t]*import[ \t]+([.\w]+)(?:[ \t]+as[ \t]+(\w+))?/gm)) out.set(m[2] ?? m[1].split(".").at(-1), { spec: m[1], name: "*" });
    return out;
  }
  for (const m of u.code.matchAll(/\bimport\s+(?!type\b)([^"'`;()]{1,4000}?)\s+from\s*["']([^"'\n]+)["']/g)) {
    const star = /\*\s+as\s+([\w$]+)/.exec(m[1]);
    if (star) out.set(star[1], { spec: m[2], name: "*" });
    const braces = /\{([^}]*)\}/.exec(m[1]);
    if (braces) list(braces[1], m[2]);
    const def = /^\s*([\w$]+)\s*(?:,|$)/.exec(m[1]);
    if (def) out.set(def[1], { spec: m[2], name: "default" });
  }
  for (const m of u.code.matchAll(/\b(?:const|let|var)\s+(?:([\w$]+)|\{([^{}]{1,2000})\})\s*=\s*(?:await\s+)?(?:require|import)\s*\(\s*["']([^"'\n]+)["']\s*\)(\.default|\.(\w+))?/g)) {
    if (m[2]) list(m[2], m[3]);
    else out.set(m[1], { spec: m[3], name: m[5] ?? "default" });
  }
  return out;
}

/** The file an import names: a path, one of tsconfig's prefixes, a package of this repository, a Python module. */
export function fileOf(x, u, spec) {
  const key = `${u.file}\0${spec}`;
  if (x.specs.has(key)) return x.specs.get(key);
  let to = null;
  if (/\.py$/.test(u.file)) {
    const dots = /^\.*/.exec(spec)[0].length;
    const rest = spec.slice(dots).split(".").filter(Boolean).join("/");
    if (dots) {
      const dir = u.file.split("/").slice(0, -dots);
      to = [...dir, rest].filter(Boolean).join("/");
      to = [`${to}.py`, `${to}/__init__.py`].find((p) => x.repo.files.has(p)) ?? null;
    } else to = x.py.get(rest) ?? null;
  } else {
    to = resolveImport(x.repo.code, u.file, spec);
    if (!to && !spec.startsWith(".")) {
      // an app in a folder of its own has its own prefixes: "@/lib/x" is lib/x or src/lib/x of a folder above the file
      const rest = spec.replace(/^(?:@|~|\$lib|#)\/|^\//, (m) => (m.startsWith("$lib") ? "lib/" : ""));
      const dirs = u.file.split("/").slice(0, -1);
      if (rest !== spec || spec.includes("/")) for (let n = dirs.length; n >= 0 && !to; n--) for (const src of ["", "src/", "app/"]) to ??= resolveImport(x.repo.code, "x", `./${[...dirs.slice(0, n), src + rest].join("/")}`);
    }
    if (!to && !spec.startsWith(".")) {
      const own = [...x.packages].find(([name]) => spec === name || spec.startsWith(`${name}/`));
      if (own) {
        const rest = spec.slice(own[0].length + 1);
        const at = own[1] ? `${own[1]}/` : "";
        to = (rest ? [`${rest}.ts`, `src/${rest}.ts`, `${rest}/index.ts`, `src/${rest}/index.ts`, `src/${rest}.tsx`, `${rest}.js`, `src/${rest}.js`] : ["src/index.ts", "index.ts", "src/index.js", "index.js", "src/main.ts", "lib/index.ts"]).map((p) => at + p).find((p) => x.repo.files.has(p)) ?? null;
      }
    }
  }
  x.specs.set(key, to);
  return to;
}

/** What a file gives under a name, through files that only pass it on. */
export function exported(x, file, name, deep = 0) {
  if (deep > 3) return null;
  const u = unit(x, file);
  const fns = fnsOf(u);
  if (name === "default" || name === "*") {
    const m = /\bexport\s+default\s+|\bmodule\.exports\s*=\s*/.exec(u.bare);
    if (!m) return null;
    const from = m.index + m[0].length;
    const to = endOf(u, from);
    const id = /^([A-Za-z_$][\w$]*)\s*$/.exec(u.bare.slice(from, to));
    if (id) return lookup(x, u, id[1], deep + 1);
    const named = /^(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)/.exec(u.bare.slice(from, from + 200));
    if (named) return fns.get(named[1]) ?? null;
    const open = u.bare.indexOf("(", from);
    return { u, name: "default", at: m.index, from, to: Math.max(to, from), params: open >= 0 && open < from + 40 && u.pair[open] > 0 ? u.code.slice(open + 1, u.pair[open]) : "", start: from };
  }
  if (fns.has(name)) return fns.get(name);
  for (const m of u.code.matchAll(/\bexport\s*(?:\{([^{}]{0,4000})\}|\*)\s*(?:from\s*["']([^"'\n]+)["'])?/g)) {
    if (m[1] !== undefined) {
      const as = new RegExp(`(?:^|[,\\s])([\\w$]+)\\s+as\\s+${name.replace(/\$/g, "\\$")}\\s*(?:,|$)|(?:^|[,\\s])(${name.replace(/\$/g, "\\$")})\\s*(?:,|$)`).exec(m[1]);
      if (!as) continue;
      const to = m[2] ? fileOf(x, u, m[2]) : null;
      if (m[2]) return to ? exported(x, to, as[1] ?? as[2], deep + 1) : null;
      return lookup(x, u, as[1] ?? as[2], deep + 1);
    }
    const to = m[2] ? fileOf(x, u, m[2]) : null;
    const got = to ? exported(x, to, name, deep + 1) : null;
    if (got) return got;
  }
  const own = importsIn(u).get(name);
  const to = own && /\.py$/.test(file) ? fileOf(x, u, own.spec) : null;
  return to ? exported(x, to, own.name, deep + 1) : null;
}

/** Nuxt and Nitro bring in what `server/utils` exports by itself: a name nobody imported may be one of those. */
function autoImport(x, u, name, deep) {
  const root = deep < 3 ? /^(.*?)server\/(?:api|routes|utils|middleware)\//.exec(u.file)?.[1] : undefined;
  if (root === undefined) return null;
  if (!x.utils) x.utils = new Map();
  if (!x.utils.has(root)) x.utils.set(root, [...x.repo.code.files.keys()].filter((p) => p.startsWith(`${root}server/utils/`) && /\.[cm]?[jt]s$/.test(p)).slice(0, 60));
  for (const p of x.utils.get(root)) if (p !== u.file && new RegExp(`\\bexport\\s+(?:const|let|(?:async\\s+)?function)\\s+${name.replace(/\$/g, "\\$")}(?![\\w$])`).test(unit(x, p).bare)) return exported(x, p, name, deep + 1);
  return null;
}

export function lookup(x, u, name, deep = 0) {
  // (the import first: `const users = require("./users")` is both)
  const i = importsIn(u).get(name);
  const file = i ? fileOf(x, u, i.spec) : null;
  return (file ? exported(x, file, i.name, deep + 1) : null) ?? fnsOf(u).get(name) ?? (i ? null : autoImport(x, u, name, deep)) ?? null;
}

/** `users.remove`: the function of an imported file, object or class. */
export function member(x, u, obj, name) {
  const i = importsIn(u).get(obj);
  if (i) {
    // Python: `from . import views` names a file, not something in one
    const inside = /\.py$/.test(u.file) ? (fileOf(x, u, `${i.spec}${/\.$/.test(i.spec) ? "" : "."}${i.name}`) ?? fileOf(x, u, i.spec)) : null;
    const file = inside ?? fileOf(x, u, i.spec);
    if (!file) return null;
    const got = /\.py$/.test(file) ? null : lookup(x, u, obj);
    return (i.name === "*" ? exported(x, file, name) : null) ?? methodOf(got?.u ?? unit(x, file), name) ?? exported(x, file, name);
  }
  const own = fnsOf(u).get(obj);
  if (!own) return null;
  const cls = /^\s*new\s+([A-Za-z_$][\w$]*)/.exec(u.bare.slice(own.from, own.from + 120));
  if (cls) {
    const c = lookup(x, u, cls[1]);
    return c ? methodOf(c.u, name) : null;
  }
  return /^\s*\{/.test(u.bare.slice(own.from, own.from + 20)) ? methodOf(u, name) : null;
}

/** The method of what a class is given: `constructor(private readonly items: ItemsService)`. */
export function held(x, u, name, method) {
  const cls = new RegExp(`\\b(?:private|public|protected|readonly)\\s+(?:readonly\\s+)?${name.replace(/\$/g, "\\$")}\\s*:\\s*([A-Z][\\w$]*)`).exec(u.bare)?.[1];
  const c = cls ? lookup(x, u, cls) : null;
  return c ? methodOf(c.u, method) : null;
}

// ------------------------------------------------------------------------------------------------ what a handler shows

const NOT_A_CALL = /^(?:if|for|while|switch|catch|return|function|await|typeof|new|import|require|super|async|def|class|print|len|str|int|dict|list|set|fetch|String|Number|Boolean|Object|Array|JSON|Math|Date|Promise|Error|Response|Request|URL|Map|Set|console|elif|and|or|not|in|with|func|make|append|array|isset|empty)$/;

/** The project's functions a text calls: [{ u, from, to, name }]. `names`: a text with no body of its own (`withAuth(handler)`) also stands for the names in it. */
export function called(x, u, from, to, names = false) {
  const key = `${from}:${to}:${names}`;
  if (u.calls.has(key)) return u.calls.get(key);
  const out = new Map();
  const add = (fn) => {
    if (fn && !(fn.u === u && fn.from >= from && fn.to <= to)) out.set(`${fn.u.file}:${fn.from}`, fn);
  };
  const text = u.bare.slice(from, to);
  for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?:(?:\?\.|\.|->|::)([A-Za-z_$][\w$]*))?\s*(?:<[^<>()\n]{0,80}>)?\(/g)) {
    if (NOT_A_CALL.test(m[1]) && !m[2]) continue;
    if (!m[2]) add(lookup(x, u, m[1]));
    else if (m[1] === "this" || m[1] === "self" || m[1] === "$this") add(methodOf(u, m[2]));
    else add(member(x, u, m[1], m[2]));
  }
  // `this.items.remove(id)`: the class the constructor names for `items`
  for (const m of text.matchAll(/\bthis\.([A-Za-z_$][\w$]*)\.([A-Za-z_$][\w$]*)\s*\(/g)) add(held(x, u, m[1], m[2]));
  for (const m of text.matchAll(/\b(?:Depends|Security)\(\s*([\w]+)(?:\.(\w+))?/g)) add(m[2] ? member(x, u, m[1], m[2]) : lookup(x, u, m[1]));
  if (/\.py$/.test(u.file)) for (const m of text.matchAll(/:[ \t]*([A-Z]\w*)[ \t]*(?=[,)=\n])/g)) {
    const kind = lookup(x, u, m[1]);
    if (kind && /^\w+[^=\n]{0,70}=[ \t]*Annotated/.test(kind.u.bare.slice(kind.from, kind.from + 160))) add(kind);
  }
  if (names) for (const m of text.matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?/g)) if (!NOT_A_CALL.test(m[1])) add(m[2] ? member(x, u, m[1], m[2]) : lookup(x, u, m[1]));
  const list = [...out.values()].slice(0, 60);
  u.calls.set(key, list);
  return list;
}

/** A header of the project's own, and a secret of its own: the two halves of a shared secret, wherever each is read. */
const OWN_HEADER = /[hH]eaders?(?:\(\))?\s*(?:\.\s*get\s*\(\s*|\[\s*|\(\s*)["'`][xX]-(?!csrf)[\w-]{0,30}(?:key|token|secret|auth|sign|cron|internal|admin|job|worker|pass)[\w-]{0,30}["'`]/i;
const OWN_SECRET = /env(?:iron)?\b\S{0,6}(?!\w*(?:STRIPE|CLIENT|NEXTAUTH|AUTH0|SUPABASE|GOOGLE|GITHUB)\w*)\b\w{0,40}(?:SECRET|PASSWORD|CRON_KEY)\b/;
/** A cheap look first, for the expressions that try something at every word. */
const FIRST = { password: /passw|bcrypt|argon|pwd|verify/i, signature: /ignature|ebhook|mac\b|HMAC|svix|timingSafe|subtle|hash_equals|onstruct|secure_comp|verif|validat|[-_]sig\b/i, limit: /_count|count\b[^\n]{0,20}[<>]|limit|throttl|too|429|slow|quota|cool|attempt|lockout|credit|budget|usage|daily|MAX_PER|PER_|perM|perD|perH|ipGuard|arcjet|take/i };
const SEEN = { ownHeader: OWN_HEADER, ownSecret: OWN_SECRET, signature: SIGNATURE, secret: SECRET, limit: LIMIT, captcha: CAPTCHA, checks: CHECKS, rows: ROW_RULES, service: SERVICE, refuses: REFUSES, password: PASSWORD };
/** What one text shows by itself: { who, signature, limit, ..., does: [], takes: [] }. */
export function own(u, from, to, x = null) {
  const key = `${from}:${to}`;
  let s = u.own.get(key);
  if (s) return s;
  const text = u.code.slice(from, Math.min(to, from + 60_000));
  // (who asks in Java and Kotlin is worked out in doors-jvm.mjs: `order.getUser()` is a field there)
  s = { who: /\.(?:java|kt)$/.test(u.file) ? null : whoIn(text, x ? (at, name) => onlyLooksUp(x, u, from + at, name) : undefined), does: [], takes: [] };
  for (const [k, re] of Object.entries(SEEN)) s[k] = (!FIRST[k] || FIRST[k].test(text)) && re.test(text);
  s.secret ||= comparesSecret(text);
  if (REPOSITORY.test(text) && (u.repository ??= /\bRepository\s*</.test(u.code))) s.deletes = true;
  for (const [k, re] of Object.entries(DOES)) if (re.test(text) || (k === "deletes" && s.deletes)) s.does.push(k);
  for (const [k, re] of Object.entries(TAKES)) if (re.test(text)) s.takes.push(k);
  if (s.does.includes("writes") || s.does.includes("deletes")) s.rows ||= u.fire ??= /from\s*["']firebase\/(?:firestore|database)["']/.test(u.code);
  u.own.set(key, s);
  return s;
}

/** The same, with the project's functions it calls, `deep` steps on. */
export function shown(x, segs, deep = 2) {
  const all = { who: null, does: new Set(), takes: new Set(), fns: [] };
  const seen = new Set();
  let edge = segs;
  for (let d = 0; d <= deep && edge.length; d++) {
    const next = [];
    for (const g of edge) {
      const id = `${g.u.file}:${g.from}:${g.to}`;
      if (seen.has(id)) continue;
      seen.add(id);
      const s = own(g.u, g.from, g.to, x);
      // far from the handler an answer of 401 says something only where the request itself is read
      if (s.who && s.who.rank === 2 && d > 0 && !/\b(?:req|request|event|ctx|context|c|headers|cookies)\b/.test(`${g.params} ${g.u.bare.slice(g.from, g.to)}`)) all.maybe = true;
      else if (s.who && (!all.who || s.who.rank < all.who.rank)) all.who = s.who;
      for (const k of Object.keys(SEEN)) all[k] ||= s[k];
      for (const k of s.does) all.does.add(k);
      if (d === 0 || (g.params && /\b(?:req|request|event|ctx|context|c)\b/.test(g.params))) for (const k of s.takes) all.takes.add(k);
      if (d) all.fns.push(g);
      if (d < deep) next.push(...called(x, g.u, g.from, g.to, d === 0 && !/=>|\bfunction\b|\bdef\b|\bfunc\b/.test(g.u.bare.slice(g.from, g.to))));
    }
    edge = next;
  }
  all.secret ||= !!(all.ownHeader && all.ownSecret);
  return all;
}

export const ONLY_NOTES = /optional|silent|attach|load|populate|maybe|initiali[sz]e|cookieParser|deserialize|^cors$|^(?:cookie|express|hono|fastify|redis|store|app)?_?sessions?(?:Middleware|Parser|Handler|Store|Plugin|Config|Options)?$|^cookies?$|csrf|xsrf|^clerkMiddleware$|^json$|^logger$/i;
export const GUARD = /auth(?!or(?:s|ing)?\b)|session|login|loggedin|signed_?in|admin|protect|guard|jwt|verify|permission|role|require_?user|current_?user|members?only|ownerOnly|bearer|keycloak|firebaseUser/i;

/** Checks that stop the request themselves. */
const STOPS = /\b(?:Depends|Security)\(|\b(?:jwtVerify|(?:require|ensure|assert)[A-Z]\w*|protect|authenticate|authorize|verify(?:Id|Access)?(?:Token|Jwt|JWT))\s*\(/;
/** What a guard's text says about who is asking, when it turns people away; an answer of 401 is enough, whatever it reads. */
export const turnsAway = (s, text) => ((s.who || s.maybe) && s.refuses ? (s.who?.text ?? "an answer that turns people away") : s.who?.rank === 0 && STOPS.test(text) ? s.who.text : null);

// (a comparison that nobody listens to: called so only where that is certain, see `unheeded`)

/** What only says whether two things are the same, and turns nobody away itself. */
const SAME = /\b(?:compare_digest|hmac\.Equal|ConstantTimeCompare|timingSafeEqual|hash_equals|(?:fixed_length_)?secure_compare|subtle\.verify)\s*\(/g;
/** `===`, `!=`: any of them. */
const IS = /(?<![=!<>])[=!]==?(?!=)/g;
/**
 * What a library answers with yes or no (Discord's `verifyKey(...)`, `nacl.sign.detached.verify(...)`, Shopify's
 * `webhooks.validate(...)`, Slack's `is_valid_request(...)`): it stops nobody by itself.
 */
const ANSWERS = /\b(?:detached\s*\.\s*verify|verifyKey|verify_key|validateRequestWithBody|validateExpressRequest|openssl_verify|sodium_crypto_sign_verify_detached|is_valid_request|ed25519\s*\.\s*Verify|VerifyInteraction|crypto\s*\.\s*verify|[wW]ebhooks\s*\.\s*validate|WebhookEvent\s*\.\s*verify|validate_hmac)\s*\(/g;
/** The same of a word that many use, by what made the thing it is asked of: `new Webhooks({ secret }).verify(...)`, `RequestValidator(key).validate(...)`. */
const ASKED_OF = /(?:\.|->)\s*(?:verify|validate|verify_?[sS]ignature|is_?[vV]alid)\s*\(/g;
const YES_OR_NO = /(?:^|[.:\\\s])(?:Webhooks|createVerify|\w{0,20}?(?:[sS]ignature|Slack|[wW]ebhook)?Verifier|RequestValidator|NewRequestValidator|EventWebhook)$/;
/** Go gives its errors back: whoever does not look at one goes on. */
const GO_ANSWERS = /\b(?:ConstructEvent\w{0,30}|(?<=\b(?:webhook|linebot|bot)\s?\.\s?)ParseRequest|Validate(?:Payload|Signature)\w{0,20}|(?:[vV]erify|[vV]alidate|[cC]heck|[iI]s)\w{0,20}(?:Signature|Webhook|Hmac|HMAC|Request)\w{0,20}|(?<=\.)(?:Verify|Ensure)|(?<=[vV]alidator\s?\.\s?)Validate)\s*\(/g;
/** A check of a library that throws by itself when the sender is somebody else: `constructEvent(...)`, `wh.verify(...)`, `authenticate.webhook(request)`; and what is said to be so, `assert.equal(ours, theirs)`. */
const THROWS = /\b[cC]onstruct_?[eE]vent\w{0,10}\s*\(|(?<!\bsubtle|\bdetached|\bcrypto)\s?(?:\.|->)\s?(?:verify|unwrap|unmarshal)\w{0,20}(?:\s*\(|!)|\bauthenticate\s*\.\s*webhook\s*\(|\btwilio\s*\.\s*webhook\s*\(|\bparse(?:ThinEvent|EventNotification)\s*\(|\bverifyKeyMiddleware\s*\(|\bverify_key_decorator\s*\(/g;
/** One whose name says that it looks at the sender, and which may throw or may answer: `verifySignature(req)`, `isFromPartner(req)`. */
const NAMED = /\b_?(?:[vV]erify|[vV]alidate|[cC]heck|[iI]s|[hH]as|[aA]ssert|[rR]equire|[eE]nsure|[mM]ust|[aA]uthenticate|[cC]onfirm|[fF]rom)(?=[A-Z_])\w{0,20}?(?:[sS]ign(?:ature|ed)|[wW]eb_?[hH]ook|[hH]mac|HMAC|[sS]ecret|[sS]ender|[cC]aller|[pP]artner)\w{0,20}[?!]?\s*\(/g;
/** The same where the name may mean something else: `verifyRequest(req)`, `checkApiKey(key)`, and `validateRequest(schema, req.body)`, which looks at the order. */
const MAY_THROW = /\b_?(?:([vV]erify|[aA]ssert|[rR]equire|[eE]nsure|[mM]ust|[aA]uthenticate|[cC]onfirm)|[vV]alidate|[cC]heck|[iI]s|[hH]as)(?=[A-Z_])\w{0,20}?(?:[rR]equest|[tT]oken|[kK]ey)(\w{0,20})\s*\(/g;
/** The word of a call that may look at a signature it is given, and throw: `webhooks.parse(body, signature, secret)`, LINE's `handler.handle(body, signature)`. */
const HANDED = /(?<![\w$])(?:parse|handle|process|receive|decode|unwrap|open|extract|read|load|construct|validate|verify|check|from)\w{0,30}[?!]?\s*\(/g;
/** What only keeps or sends on what it is given: `db.log.create({ signature })`, `queue.add("order", { body, signature })`. */
const KEEPS = /^(?:create\w*|insert\w*|save\w*|store\w*|add\w*|push|publish\w*|enqueue\w*|put|send\w*|emit|dispatch\w*|update\w*|upsert\w*|set\w*|write\w*|append\w*|forward\w*|fetch\w*|axios|find\w*|where|filter\w*|select|query|exists|count|first|eq|match\w*|invoke\w*|trigger\w*|delay|perform_\w+)$/;
/** What a `catch` says that turns away whoever sends a wrong signature. */
const REFUSES_IT = /\b4\d\d\b|[bB]ad_?[rR]equest|[uU]nauthori[sz]ed|[fF]orbidden|\b(?:throw|raise|abort)\b/;
/** Checks by the package they come from: LINE's `middleware(config)` answers by itself, Sanity's `parseBody(req, secret)` says yes or no. */
const OF_PACKAGE = [[/^@line\/bot-sdk$/, "middleware", "stops"], [/^next-sanity\b/, "parseBody", "gives"]];
/** The words that a file has for one of these: [[name, "gives"]], `line\.middleware`. */
const packaged = (u) => (u?.js ? [...importsIn(u)].flatMap(([name, { spec, name: as }]) => OF_PACKAGE.filter(([from, fn]) => from.test(spec) && (as === fn || as === "*" || as === "default")).map(([, fn, is]) => [new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$&")}${as === fn ? "" : `\\s?\\.\\s?${fn}`}\\s*(?:<[^()\\n]{0,200}>)?\\(`, "g"), is])) : []);
/** Whether a piece of a file calls a check that is known by the package it comes from. */
export const ofPackage = (u, from, to) => packaged(u).some(([re]) => re.test(u.bare.slice(from, to)));
/** What throws when two things are not the same: `assert.strictEqual(ours, theirs)`, `assertEquals(...)`, `expect(ours).toBe(theirs)`. */
const ASSERTS = /(?:\bassert\w{0,10}\s*\.\s*\w{0,20}|\bassert\w{0,20}|\bexpect\s*\([^;\n]{0,200}\)\s*\.\s*[\w.]{0,40})$/;
/** Two things held against each other by a function: `ours.equals(theirs)`, `safeCompare(ours, theirs)`. */
const EQUALS = /\.(?:equals|compare|localeCompare)\s*\(|\b\w{0,20}(?:[eE]quals?|EQUALS?|[cC]ompare|[mM]atches|EqualFold|strn?cmp|tsscmp|scmp|[sS]ame\w{0,12})\s*\(/g;
/** A signature, a key, or what one is made with. */
const SEALED = /hmac|digest|signature|secret|_key\b|\bkey\b|api-?key|token|\bsig\b|\bmac\b|createHash|authorization/i;
/** What came with the request. */
const SENT = /\b(?:req|request|headers?|query|params|body|cookies?|input|event|ctx|context|args|r|c)\b|\$_|->header|authorization/i;
/** What came with the request as it came, or all of it. */
const WHOLE = /^\s*(?:await\s+)?(?:(?:req|request|ctx|context|c|r|event)(?:\s*\.\s*(?:body|headers|query|raw\w{0,8}|req|request))?|body|headers|payload|raw\w{0,8}|\$request)\s*$|\braw_?[bB]ody\b|\bget_data\b|getContent\b/;
/** The request itself, or the text it came with. */
const REQUEST = /^\s*(?:await\s+)?(?:req|request|ctx|context|c|r|event|\$request)\s*$|\braw_?[bB]ody\b|\bget_data\b|getContent\b/;
const NEVER = /(?!)/;
/** What came beside the request, or its text as it came: `const given = request.headers.get("x-seal")`, `await request.text()`. */
const AS_SENT = /\b(?:headers?|Headers?|HTTP_\w+|GetHeader|raw_?[bB]ody|get_data|getContent|ReadAll|GetRawData)\b|\.\s*(?:text|arrayBuffer|body)\s*\(\s*\)|php:\/\/input/;
/** What is written down: `console.log(good)`, `Log::info($good)`, `log.Println(good)`, `span.setAttribute("good", good)`; Go's `log.Panic` and `log.Fatal` end the request. */
const WRITES_DOWN = /(?:\bconsole\s*\.\s*(?!assert\b)\w{1,20}|\b(?:log|logger|logging|slog|Log|Logger|winston|pino|LOG|LOGGER)\s*(?:\(\)\s*)?(?:\.|::|->)\s*(?!(?:Fatal|Panic|Exit)\w{0,5}\b|assert|secure|check|verify|require|ensure|must)\w{1,20}|\b(?:metrics?|statsd?|stats|span|[sS]entry|newrelic|tracer|telemetry|counter|meter)\s*(?:\.|::|->)\s*\w{1,20}|\.\s*(?:setAttributes?|captureMessage|captureException|addBreadcrumb)|\b\w{0,20}(?:[lL]ogs?|[aA]udits?)\s*\.\s*(?:create|insert|insertOne|add|push|write|record)|(?<![\w$.])debug|(?<![\w$])(?:log|print|println|printf|puts|pp|print_r|var_dump|error_log|fmt\s*\.\s*F?[pP]rint\w{0,5}))\s*$/;
/** What is answered: `res.status(200).json({ ok: good })`, `Response.json({ ok })`, `jsonify(ok=good)`. */
const ANSWERS_WITH = /(?:\b(?:res|response|reply|resp|ctx|context|c|h)(?:\s*\.\s*(?:status|code|type|header|set)\s*\([^()]{0,60}\)){0,4}\s*\.\s*(?:json|jsonp|send|end|text|html|JSON|String|IndentedJSON)|\bResponse(?:\s*\.\s*json)?|\bNextResponse(?:\s*\.\s*json)?|(?<![\w$.])(?:jsonify|JSONResponse|JsonResponse|HttpResponse|json)|\bresponse\(\)->json|\bNewEncoder\(\w{1,20}\)\.Encode)\s*$/;
/** What only gives the same thing in another form: `String(good)`, `JSON.stringify({ good })`. */
const SAME_AGAIN = /(?:(?<![\w$.])(?:String|str|repr|Boolean|bool|int|Number|json_encode|strval)|\bJSON\s*\.\s*stringify|\bjson\s*\.\s*dumps|\bstrconv\s*\.\s*FormatBool|\bfmt\s*\.\s*Sprint\w{0,2})\s*$/;

/** What gives the message back, and no key: `constructEvent(body, sig, secret)`, `JSON.parse(body)`, `verifyHook(body, sig)`. */
const GIVES_BACK = /(?<![\w$])(?:[cC]onstruct_?(?:[eE]vent\w{0,10}|from)|json_decode|loads|\w{0,30}?(?:[vV]erif|[vV]alidat|[uU]nwrap|[uU]nmarshal)\w{0,30}|\w{0,20}?[pP]arse(?!\w{0,20}(?:[sS]ig|[kK]ey|[tT]oken|[hH]ead|Int|Float))\w{0,20})\s{0,4}[!?]?\(/;
/**
 * What a line gives to a name, without what is asked before it and without such a call and what that is given: nothing of
 * `sig ? constructEvent(body, sig, secret) : JSON.parse(body)`, and `.signature` of `JSON.parse(body).signature`.
 */
function valueOf(text) {
  if (!GIVES_BACK.test(text)) return text;
  let [out, part, deep] = ["", "", 0];
  for (let k = 0; k <= text.length; k++) {
    const ch = text[k] ?? "";
    const stop = deep ? null : k === text.length ? [""] : /^(?:\?\?|\|\||&&|\?(?!\.)|:(?!:))/.exec(text.slice(k, k + 2));
    if (stop) {
      if (!/^(?:&&|\?)$/.test(stop[0])) out += ` ${part}`;
      part = "";
      k += Math.max(0, stop[0].length - 1);
    } else {
      // (the call itself, with what it is asked of: `new Webhook(secret).verify(body, headers)`)
      if (ch === "(" && !deep && GIVES_BACK.test(`${/[\w$]*[!?]?\s*$/.exec(part)[0]}(`)) {
        for (let n = 0; k < text.length; k++) if (text[k] === "(") n++;
        else if (text[k] === ")" && --n === 0) break;
        part = "";
        continue;
      }
      if (/[([{]/.test(ch)) deep++;
      else if (/[)\]}]/.test(ch)) deep = Math.max(0, deep - 1);
      part += ch;
    }
  }
  return out;
}
/** The app's own settings, on what a framework hands to a handler: `c.env.MAIL_KEY`, `request.app.config["KEY"]`; Ruby's `request.env["HTTP_X_SEAL"]` came with the request. */
const ITS_OWN = /\b(?:c|ctx|context|event|req|request|r)\b[\w$.?]{0,40}?\.\s{0,4}(?:env|environ|config|settings|secrets)\b(?!\s{0,4}\[\s{0,4}["']HTTP_)(?:\??\.[\w$]{1,60}|\[[^\]\n]{0,80}\]){0,4}/g;

/** The names a text gives to something that matches: `const ours = createHmac(...)`. */
function namesFor(code, re) {
  const out = new Set();
  const says = (text) => re.test(re === SEALED ? valueOf(text) : re === SENT ? text.replace(ITS_OWN, " ") : text);
  for (const m of code.matchAll(/(?<![\w$.])(\$?[A-Za-z_][\w$]{0,60})\s{0,4}(?::[ \t]{0,4}[\w<>[\]| ]{1,40})?(?::=|=(?![=>~]))(?:[ \t]{0,9}\n[ \t]{0,60})?([^;\n]{0,300})/g)) if (says(m[2])) out.add(m[1]);
  return out;
}
const anyOf = (names, text) => names.size > 0 && [...text.matchAll(/(?<![\w$.])\$?[A-Za-z_][\w$]*/g)].some((m) => names.has(m[0]));

/** A text with its brackets, for the readers below. `bare`: the same text without what its strings say. */
function bracketsOf(code, bare = code) {
  const t = { code, bare, pair: pairsOf(bare), def: /\bdef\s/.test(bare) ? [...bare.matchAll(/^([ \t]*)(?:async[ \t]+)?def[ \t]/gm)].map((m) => [m.index, m[1].length]) : null };
  enclosing(t, 0, "{");
  return t;
}

/** Whether what a function is given has a key or a signature in it, or the whole request: `known(req)`, `check(ours, theirs)`, not `merge(req.body.lines)`. */
function handsOver(t, open, sealed, whole = WHOLE) {
  if (t.pair[open] < 0) return true;
  // (`hasKeys(req.body, ["id", "token"])`: the names of the fields it wants)
  const args = t.code.slice(open + 1, Math.min(t.pair[open], open + 600)).replace(/(?<![\w$)\]])\[\s*(?:["'`][^"'`\n]{0,60}["'`]\s*,?\s*){1,30}\]/g, "0");
  return SEALED.test(args) || anyOf(sealed, args) || args.split(",").some((a) => whole.test(a));
}

/** Where the thing begins that a call at `i` belongs to: the `ours` of `ours.equals(theirs)`. */
function receiver(t, i) {
  for (let k = i, n = 0; n < 40; n++) {
    // (`receiver` and `.verify(...)` on the next line)
    if (/^\s?(?:\?\.|\.|->)/.test(t.bare.slice(k, k + 3))) k -= /\s{0,80}$/.exec(t.bare.slice(Math.max(0, k - 80), k))[0].length;
    const m = /[\w$@.!?:>-]+$/.exec(t.bare.slice(Math.max(0, k - 100), k))?.[0].replace(/^[^]*(?<![?\-])[:>](?!:)(?<!::)|^[!?-]+/, "");
    if (m) k -= m.length;
    if (!/[)\]]/.test(t.bare[k - 1] ?? "") || t.pair[k - 1] < 0 || !/^[.[(?]/.test(t.bare.slice(k, k + 1))) return k - (k < i ? (/\bnew\s{1,9}$/.exec(t.bare.slice(Math.max(0, k - 14), k))?.[0].length ?? 0) : 0);
    k = t.pair[k - 1];
  }
  return i;
}

/** What goes through a list, one by one: in `lines.filter((l) => l.key === first.key)` two lines are held against each other. */
const EACH = /\.\s*(?:find\w{0,10}|filter|some|every|map|flatMap|forEach|sort|toSorted|reduce)\s*$/;

/** How many names of one text, and of one file, are looked up. */
const NAMES = 60;
/** What a name was made by, in its text, its file or the file that it comes from: "crypto.createVerify" of `const seal = crypto.createVerify("RSA-SHA256")`. */
function madeBy(t, name) {
  const re = new RegExp(`(?<![\\w$])${name.replace(/\$/g, "\\$&")}\\s{0,4}(?:(?::[^=\\n]{1,60})?(?::=|=(?![=>~]))|:(?=\\s{0,9}new\\s))\\s{0,60}(?:await\\s{1,9})?(?:new\\s{1,9})?([\\w$.:\\\\]{1,80}?)(?:\\.new\\b|\\s{0,4}\\()`);
  const once = (at, find) => {
    const memo = (at.made ??= new Map());
    if (!memo.has(name)) memo.set(name, memo.size < NAMES ? find() : null);
    return memo.get(name);
  };
  const inFile = (u) => once(u, () => re.exec(u.code)?.[1] ?? null);
  const elsewhere = () => {
    const from = importsIn(t.u).get(name);
    const file = from ? fileOf(t.x, t.u, from.spec) : null;
    if (!file) return null;
    // (`export default new Webhooks({ secret })`)
    const it = lookup(t.x, t.u, name);
    return (it && /^\s{0,60}(?:await\s{1,9})?(?:new\s{1,9})?([\w$.]{1,80})\s{0,4}\(/.exec(it.u.code.slice(it.from, it.from + 200))?.[1]) ?? (from.name === name ? inFile(unit(t.x, file)) : null);
  };
  return once(t, () => re.exec(t.code)?.[1] ?? (t.u ? (inFile(t.u) ?? elsewhere()) : null)) ?? "";
}
/** What the `.verify(` or `.validate(` at `i` is asked of, and what made that: ["hooks", "Webhooks"]. */
function askedOf(t, i) {
  const of = t.code.slice(receiver(t, i), i).trim();
  // (`hooks`, `this.hooks`, `lib.hooks`)
  const one = /^(?:[\w$@]+\s*(?:\.|->)\s*)?([\w$@]+)$/.exec(of)?.[1];
  const made = one ? madeBy(t, one) : "";
  if (made || one === of) return [of, made];
  // (Octokit's `app.webhooks`)
  const app = /(?:^|[.>])([\w$@]+)\s*\.\s*webhooks$/.exec(of);
  if (app) return [of, /(?:^|\.)(?:\w{0,20}App|Octokit|Probot)$/.test(madeBy(t, app[1])) ? "Webhooks" : ""];
  return [of, [...of.matchAll(/([\w$.:\\]{1,80})\s*\(/g)].slice(0, 8).map((m) => m[1].replace(/\.new$/, "")).find((m) => YES_OR_NO.test(m)) ?? ""];
}
/** Whether the thing a `.verify(` or a `.validate(` is asked of answers with yes or no. */
const saysYesOrNo = (t, i) => YES_OR_NO.test(askedOf(t, i)[1]);
/** Whether it is one that is known to throw: `new Webhook(secret)` of Svix, `jwt`. */
const throwsItself = (t, i) => askedOf(t, i).some((of) => /(?:^|[.:\s])(?:Webhook|jwt|JWT|jsonwebtoken|jose)$/.test(of));
/** A name for something that is yes or no. */
const TRUTH = /^(?:(?:is|was|has|are)[A-Z_]\w*|\w*(?:[vV]alid|[vV]erified|[tT]rusted|[mM]atch(?:es|ed)?|[aA]uthentic|OK|Ok)|ok|good|bad|same|equal|genuine|passes|passed|legit)$/;
/** Whether what the call at `i` gives is taken for yes or no: `if (!verifySignature(req))`, `const good = verifySignature(req)`. */
function takenAsTruth(t, i) {
  const before = t.bare.slice(Math.max(0, receiver(t, i) - 90), receiver(t, i));
  if (/(?:!|\bnot\s|\bif\s*\(|\bif\s|\bunless\s|\|\||&&|\b(?:and|or)\s|\breturn\s|=>)\s*\(?\s*(?:await\s+)?$/.test(before)) return true;
  const to = /(?<![\w$.])(\$?[A-Za-z_][\w$]{0,60})\s*(?::\s*\w{1,20}\s*)?(?::=|=(?![=>~]))\s*(?:await\s+)?$/.exec(before);
  return !!to && TRUTH.test(to[1].replace("$", ""));
}

/**
 * Whether the call at `i` is given the signature with what was sent, and its `try` ends in a `catch` that turns away
 * whoever sends a wrong one: `try { events = webhooks.parse(body, secret, signature); } catch { res.status(498).end(); }`.
 * Either the secret goes in too, or the `catch` says that it is about the signature.
 */
function handedTo(t, i, end) {
  const { code, bare, pair } = t;
  const args = pair[end - 1] > 0 ? argsIn(t, end - 1).slice(0, 8).map(([a, z]) => code.slice(a, Math.min(z, a + 200))) : [];
  const names = sigNames(t);
  const at = args.findIndex((a) => SIG_NAME.test(a) || anyOf(names, a) || /^\s*(?:Object\s?\.\s?fromEntries\s?\(\s*)?(?:[\w$]{1,20}\s?\.\s?)?(?:headers|\w{1,30}Headers)(?:\.entries\(\))?[\s)]*$/.test(a));
  if (at < 0) return false;
  const rest = args.filter((_, n) => n !== at);
  if (!rest.some((a) => AS_IT_CAME.test(a) || /\b(?:raw\w{0,10}|data|text|request)\b/.test(a) || anyOf((t.sent ??= namesFor(code, AS_SENT)), a))) return false;
  const r = tryAround(t, i);
  if (!r?.caught.length || !r.caught.every(([a, z]) => LEAVES.test(bare.slice(a, z)) && REFUSES_IT.test(code.slice(a, z)))) return false;
  return rest.some((a) => /secret|_key\b|[a-z]Key\b/i.test(a)) || /signature|[vV]erif/i.test(code.slice(r.to, r.end));
}
/** The word of a call that is given the signature and is none of the project's own, whose doings could not be read: "parse" of `lib.parse(body, sig)`; null where there is none. */
function givenTo(t) {
  const names = sigNames(t);
  for (const m of t.bare.matchAll(/(?<![\w$])([A-Za-z_][\w$]{0,60})\s{0,4}\(/g)) {
    const open = m.index + m[0].length - 1;
    if (t.pair[open] < 0 || t.pair[open] - open > 600 || KEEPS.test(m[1]) || NOT_A_CALL.test(m[1]) || (NO_QUESTION.test(m[1]) && m[1] !== "parse") || WRITES_DOWN.test(t.bare.slice(Math.max(0, open - 100), open))) continue;
    if ([...(t.near?.keys() ?? [])].some((n) => n.split(/\W+/).at(-1) === m[1])) continue;
    const args = argsIn(t, open).map(([a, z]) => t.code.slice(a, z));
    if (args.length > 1 && args.some((a) => anyOf(names, a) && !/[({]/.test(a))) return m[1];
  }
  return null;
}

/** How many places of one text are looked at. */
const MOST = 200;
/**
 * The places where a text may hold a key or a signature against another one, { list, sure, odd }. `list`, [{ i, end,
 * plain, left, right, idle, by }]: each that says yes or no, and each that throws into a `catch` which goes on
 * (`idle`: from where to where), without those that only ask whether something is there or how long it is; `by`: a
 * library or a function of the project says it. `sure`, [{ i, end }]: what stops the request by itself, or may.
 * `odd`: there are too many. `t.near`: what the project's functions that it calls are, by their names (`kindOf`).
 */
function checksIn(t) {
  if (t.checks) return t.checks;
  const { code, bare, pair, out: around } = t;
  const all = (t.checks = { list: [], sure: [], odd: false });
  const { list, sure } = all;
  const idles = [];
  const each = (re, fn, byName = false) => {
    for (const m of code.matchAll(re)) {
      if (list.length + sure.length > MOST) return void (all.odd = true);
      const [i, end] = [m.index, m.index + m[0].length];
      // (`def verify_webhook(data, seal):` is no call)
      if (/\b(?:def|function|func)\s+(?:\([^()\n]{0,80}\)\s*)?(?:self\.)?$/.test(bare.slice(Math.max(0, i - 100), i))) continue;
      if (![...list, ...sure, ...(byName ? idles : [])].some((o) => o.i < end && o.end > i)) fn(m, i, end);
    }
  };
  const closes = (end) => (pair[end - 1] > 0 ? pair[end - 1] + 1 : end);
  // (what is asked of something begins there: `new Webhooks({ secret }).verify(...)`)
  const of = (i) => (/(?:\.|->|::)\s?$/.test(bare.slice(Math.max(0, i - 3), i)) || /^\s?(?:\.|->)/.test(bare.slice(i, i + 3)) ? receiver(t, i) : i);
  // (a check that throws, in a `try` whose `catch` goes on, stops nobody)
  const throwing = (i, end, lib = false) => {
    const caught = caughtAt(t, end);
    // (`const event = await check(sig).catch(() => null) ?? JSON.parse(body)`)
    const to = caught && !caught.raw ? /(\$?[A-Za-z_][\w$]{0,60})\s*(?::[^=\n]{1,60})?=\s*\(?\s*(?:await\s+)?$/.exec(bare.slice(Math.max(0, of(i) - 140), of(i)))?.[1] : null;
    const raw = caught && (caught.raw || (to && refilled(code.slice(closes(caught.end), functionEnd(t, i)), to)));
    if (caught) list.push({ i: of(i), end: caught.end, by: true, ...(raw ? { idle: [i, closes(caught.end)] } : {}) });
    else if (swallowed(t, i)) list.push({ i, end, by: true, idle: [i, closes(end)] });
    else sure.push({ i, end, lib });
  };
  const sealed = namesFor(code, SEALED);
  // (`VerifyKey(bytes.fromhex(KEY))` makes a key: only in Go does a function begin with a capital)
  const aClass = (name) => !t.go && /^_?[A-Z]/.test(name);
  // (`merge(req.body.lines)`, which compares the keys of two lines, is given no key and not the request)
  const came = t.near?.size ? namesFor(code, AS_SENT) : null;
  const given = (end) => bare[end - 1] !== "(" || (pair[end - 1] > 0 && !code.slice(end, pair[end - 1]).trim()) || handsOver(t, end - 1, sealed) || anyOf(came, code.slice(end, Math.min(closes(end), end + 600)));
  for (const [name, { is, fn: its }] of t.near ?? []) each(new RegExp(`(?<![\\w$.>:@])${name.replace(/[$?.]/g, "\\$&")}${t.ruby ? "(?![\\w?!])(?:\\s{0,2}\\()?" : "\\s{0,4}(?:<[^<>()\\n]{0,80}>)?\\("}`, "g"), (m, i, end) => {
    // (`same(ours, theirs)` of the project itself, which says yes to all)
    if (is === "none" || !given(end)) idles.push({ i, end, deaf: is === "none" && !!t.x && bare[end - 1] === "(" && ((args) => args.length > 0 && args.every(([a]) => ignores(t.x, its, takenAs(t, end - 1, a, its))))(argsIn(t, end - 1).slice(0, 6)) });
    else if (is === "idle") list.push({ i, end, by: true, idle: [i, closes(end)] });
    else if (is === "gives") list.push({ i, end: caughtAt(t, end)?.end ?? end, by: true });
    else throwing(i, end);
  });
  each(SAME, (m, i, end) => list.push({ i, end }));
  each(ANSWERS, (m, i, end) => list.push({ i: of(i), end, by: true, valid: /validate\s*\($/.test(m[0]) }));
  each(/\bvalidateRequest\s*\(/g, (m, i, end) => SEALED.test(code.slice(end, Math.min(closes(end), end + 600))) && list.push({ i, end, by: true }));
  each(ASKED_OF, (m, i, end) => saysYesOrNo(t, i) && list.push({ i: receiver(t, i), end, by: true }));
  if (t.go) each(GO_ANSWERS, (m, i, end) => list.push({ i, end, by: true }));
  each(THROWS, (m, i, end) => /webhook\s*\($/.test(m[0]) && /\bvalidate\s*:\s*false\b/.test(code.slice(end, closes(end))) ? idles.push({ i, end }) : /(?:\.|->)\s?verify\w{0,20}\s*\($/.test(m[0]) && takenAsTruth(t, i) && !throwsItself(t, i) ? list.push({ i: receiver(t, i), end: caughtAt(t, end)?.end ?? end, by: true }) : throwing(i, end, m[0].startsWith("parse")), true);
  each(NAMED, (m, i, end) => {
    // (`hasSignature(req)` only asks whether one came)
    if (aClass(m[0]) || (/^_?[hH]as/.test(m[0]) && !/[vV]alid|[gG]ood|[cC]orrect/.test(m[0]))) return;
    if (takenAsTruth(t, i)) list.push({ i, end, by: true });
    else throwing(i, end);
  }, true);
  each(MAY_THROW, (m, i, end) => {
    // (`checkRequestSize(req)` asks for something else, `checkRequest(req)` may not)
    if (!aClass(m[0]) && handsOver(t, end - 1, sealed, m[1] || !m[2] ? REQUEST : NEVER)) throwing(i, end);
  }, true);
  for (const [re, is] of packaged(t.u)) each(re, (m, i, end) => (is === "gives" ? list.push({ i, end, by: true, lib: true }) : sure.push({ i, end, lib: true })));
  // `events = parser.parse(body, signature)` in a `try` whose `catch` turns away whoever sends a wrong one: a library's own check
  each(HANDED, (m, i, end) => handedTo(t, i, end) && sure.push({ i, end, lib: true }), true);
  const about = (text) => SEALED.test(text) || anyOf(sealed, text) || /verification_?status/i.test(text);
  // (`lines.filter((l) => l.key === first.key)`: two lines are held against each other, and nothing that was sent as a key)
  let asSent = null;
  const lines = (from, to) => {
    let k = around[from];
    for (let deep = 0; k >= 0 && deep < 6 && !(bare[k] === "(" && EACH.test(bare.slice(Math.max(0, k - 40), k))); deep++) k = around[k];
    if (k < 0 || bare[k] !== "(") return false;
    const end = pair[k] < 0 ? to + 100 : Math.min(pair[k], to + 100);
    return !(asSent ??= sentIn(code))(code.slice(Math.max(k + 1, from - 100), from).replace(/^[^]*=>/, "")) && !asSent(code.slice(to, end));
  };
  each(EQUALS, (m, i, end) => {
    const from = m[0][0] === "." ? receiver(t, i) : i;
    if (!about(code.slice(from, Math.min(pair[end - 1] < 0 ? code.length : pair[end - 1], end + 300))) || lines(i, end)) return;
    if (idles.some((o) => o.deaf && o.i < end && o.end > i)) return;
    // (`assert.equal(ours, theirs)` throws)
    if (ASSERTS.test(bare.slice(Math.max(0, i - 260), end - 1).trimEnd())) throwing(i, end);
    else list.push({ i: from, end });
  });
  each(IS, (m, i, end) => {
    const left = code.slice(Math.max(0, i - 100), i).replace(/^[^]*(?:[;{}\n]|&&|\|\|)/, "").trimEnd();
    const right = /^(?:[^;\n&|]|[&|](?![&|])){0,100}/.exec(code.slice(end))[0].trimStart();
    // (`if (sig === null)`, `typeof sig !== "string"`, `ours.length !== theirs.length`: nothing is held against it)
    if (/^(?:null|undefined|None|nil|NULL|true|false|True|False|-?\d|(["'`])\1)/.test(right) || /(?:\bnull|\bundefined|\bNone|\bnil|(["'`])\1)$/.test(left) || /\btypeof\b/.test(left) || /(?:[lL]ength|\blen\s*\([^()]*\)|\.size)$/.test(left)) return;
    // (`req.get("idempotency-key") === last.key`: whether the same order was sent twice)
    if (!(about(left) || about(right)) || /idempot/i.test(left + right) || lines(i, end)) return;
    list.push({ i, end, plain: true, left, right });
  });
  return all;
}
/** The places of `checksIn` that say yes or no, or null where one of them stops the request by itself, or may. */
function holds(t) {
  const { list, sure, odd } = checksIn(t);
  return odd || sure.length ? null : list;
}

/** The word in front of the brackets that end right before the `{` at `open`: "if", "switch", or "" for a function's; null where there are none. */
export function wordBefore(u, open) {
  const gap = /\)\s{0,200}$/.exec(u.bare.slice(Math.max(0, open - 200), open))?.[0].length;
  const from = gap ? u.pair[open - gap] : -1;
  return from < 0 ? null : (/\b(if|for|while|switch|catch|with)\s*$/.exec(u.bare.slice(Math.max(0, from - 12), from))?.[1] ?? "");
}
/** Whether the `{` at `open` is the body of a function: `async fetch(request, env): Promise<Response> {`. */
export function startsFunction(u, open) {
  if (/=>\s*$/.test(u.bare.slice(Math.max(0, open - 40), open)) || wordBefore(u, open) === "") return true;
  const near = Math.max(0, open - 300);
  const close = near + u.bare.slice(near, open).lastIndexOf(")");
  return close >= near && /^\s*:/.test(u.bare.slice(close + 1, open)) && bodyAfter(u, close) === open;
}

/** A line that something begins after: Python's `try:` and `if good:` (`py`), and `case "paid":`. */
const opens = (py, line) => (py ? /:[ \t]*$/ : /^[ \t]*(?:case\b[^?]{1,160}|default[ \t]*):[ \t]*$/).test(line);
/** Where the statement around `i` begins, at most `far` back; -1 when `i` is inside a call or a list, or that is not clear. */
function beginsAt(t, i, far = 600) {
  const open = t.out[i];
  if (open >= 0 && t.bare[open] !== "{") return -1;
  for (let k = i - 1; k >= Math.max(0, i - far); k--) {
    const ch = t.bare[k];
    if (k === open || ch === ";") return k + 1;
    if (ch === ")" || ch === "]" || ch === "}") {
      if (ch === "}" || t.pair[k] < 0) return ch === "}" ? k + 1 : -1;
      k = t.pair[k];
    } else if (ch === "\n" && opens(t.def && !t.ruby, t.bare.slice(Math.max(0, k - 200), k).split("\n").at(-1))) return k + 1;
    else if (ch === "\n" && !/(?:[=+\-*/&|?:<>,.!~%^\\]|\b(?:return|await|not|and|or|in|if|else|yield|new|typeof|throw|raise|assert|unless|elif|elsif|case|do|then))\s*$/.test(t.bare.slice(Math.max(0, k - 60), k)) && !/^\s*(?:&&|\|\||[?:.+]|and\b|or\b)/.test(t.bare.slice(k, k + 200))) return k + 1;
  }
  return i <= far && open < 0 ? 0 : -1;
}

/** What ends the request where it is given to something that writes down: `console.warn("bad", res.sendStatus(401))`. */
const ENDS_IT = /\b(?:res|response|reply)\s*\.\s*(?:(?:end|send)\s*\(|(?:status|sendStatus|json|code)\s*\((?!\s*\)))|\b(?:throw|raise|exit|die|abort\w{0,20})\b/;
/** Where the call that writes something down at `k` ends, or -1: `await logger.warn("bad")`, `log.Warn().Msg("bad")`, Ruby's `logger.warn "bad"`. */
function writeEnd(t, k, to) {
  const { bare, pair } = t;
  const m = /^(?:(?:await|void)\s{1,9}|_\s{0,4}=\s{0,4})?((?:[\w$@]{1,60}(?:\(\))?(?:\?\.|\.|::|->)){0,6}[\w$]{1,40})([ \t]{0,9}\(|[ \t]{1,9}(?=["'`\w$@:#]))/.exec(bare.slice(k, Math.min(to, k + 400)));
  if (!m || !WRITES_DOWN.test(m[1])) return -1;
  let end = k + m[0].length;
  if (m[2].endsWith("(")) {
    for (let open = end - 1, n = 0; open >= 0 && n < 8; n++) {
      if (pair[open] < 0 || pair[open] >= to) return -1;
      end = pair[open] + 1;
      const more = /^\s{0,40}(?:\?\.|\.|->)\s{0,4}[\w$]{1,40}\s{0,4}\(/.exec(bare.slice(end, Math.min(to, end + 140)));
      open = more ? end + more[0].length - 1 : -1;
    }
  } else {
    const said = /^[^\n;]*/.exec(bare.slice(end, Math.min(to, end + 400)))[0];
    // (Ruby's `logger.warn "bad" and return`)
    if (/&&|\|\||\b(?:and|or|return|next)\b/.test(said)) return -1;
    end += said.length;
  }
  const rest = bare.slice(end, Math.min(to, end + 200));
  return ENDS_IT.test(bare.slice(k, end)) || !/^[ \t]*(?:;|\n|\r|\}|$)/.test(rest) || /^\s*(?:&&|\|\||[?.,])/.test(rest) ? -1 : end;
}
/** What answers and does not leave: `res.status(401).send("bad")` without a `return`, `http.Error(w, "bad", 401)`, `http_response_code(401)`, FastAPI's `HTTPException(401)` without a `raise`. */
const ONLY_ANSWERS = /^(?:(?:await|void)\s{1,9})?(?:(?:res|response|reply)\s{0,4}\.\s{0,9}(?:status|sendStatus|send|json|end|code|type|set|header|setHeader|writeHead|write|text)|http\s?\.\s?Error|\w{1,12}\s?\.\s?(?:WriteHeader|Write)|\w{1,12}\.Header\(\)\.Set|http_response_code|header|(?:c|ctx|context)\s?\.\s?(?:JSON|String|SendStatus|SendString|text|json|html)|(?:Next)?Response\s?\.\s?json|new\s{1,4}(?:Next)?Response|response|jsonify|make_response|J[sS][oO][nN]Response|(?:new\s{1,4})?[A-Z]\w{0,40}(?:Exception|Error)|self\s?\.\s?(?:set_status|write|finish|send_response|send_error|end_headers))\s{0,4}\(/;
/** The same where a field says it: Koa's `ctx.status = 401`, `res.statusCode = 401`, Elysia's `set.status = 401`; PHP's `echo "bad"`. */
const SETS_ANSWER = /^(?:(?:ctx|context|res|response|reply|resp|set|c)\s?\.\s?(?:status|statusCode|statusMessage|status_code|body|message|type)\s{0,4}=(?!=)|(?:echo|print)\b(?!\s{0,4}\())[^;\n(]{0,300}(?=;|\n|$)/;
/** Where such an answer at `k` ends, or -1. */
function answerEnd(t, k, to) {
  const { bare, pair } = t;
  const text = bare.slice(k, Math.min(to, k + 400));
  const m = t.ruby ? null : ONLY_ANSWERS.exec(text);
  if (!m) return t.ruby ? -1 : k + (SETS_ANSWER.exec(text)?.[0].length ?? -1 - k);
  let end = k;
  for (let open = k + m[0].length - 1, n = 0; open >= 0 && n < 8; n++) {
    if (pair[open] < 0 || pair[open] >= to) return -1;
    end = pair[open] + 1;
    const more = /^\s{0,40}(?:\?\.|\.|->)\s{0,4}[\w$]{1,40}\s{0,4}\(/.exec(bare.slice(end, Math.min(to, end + 140)));
    open = more ? end + more[0].length - 1 : -1;
  }
  return !/\b(?:throw|raise|exit|die|next|return)\b/.test(bare.slice(k, end)) && /^[ \t]*(?:;|\n|\r|\}|$)/.test(bare.slice(end, Math.min(to, end + 200))) ? end : -1;
}
/**
 * Whether nothing but writing down is done between `from` and `to`, or nothing at all: `{ console.warn("bad"); }`,
 * `pass`. `how`: an answer that does not leave is taken for no more than that, and `how.answers` is set.
 */
function onlyWrites(t, from, to, how = null) {
  for (let k = from, n = 0; n < 40; n++) {
    k += /^(?:[\s;]|pass\b|\.\.\.){0,300}/.exec(t.bare.slice(k, Math.min(to, k + 1_300)))[0].length;
    if (k >= to) return true;
    if (/[\s;]/.test(t.bare[k])) continue;
    const end = writeEnd(t, k, to);
    const answer = end < 0 && how ? answerEnd(t, k, to) : -1;
    if (answer >= 0) how.answers = true;
    k = Math.max(end, answer);
    if (k < 0) return false;
  }
  return false;
}

/** The longest part of a handler that is looked at for what only writes something down. */
const SHORT = 2_000;
/** Where a branch that only writes down ends, or -1. `k`: right after what is asked; `line`: where the `if` begins; `how`: see `onlyWrites`. */
function branchEnd(t, k, line, how) {
  const { bare, pair } = t;
  const next = /^[ \t]*(?:(\{)|(:)(?=\s|$)|(?:then\b[ \t]*)?(\n)|)/.exec(bare.slice(k, k + 80));
  if (next[1] || /^\s*\{/.test(bare.slice(k, k + 80))) {
    const at = bare.indexOf("{", k);
    const end = pair[at];
    return end < 0 || end - at > SHORT || !onlyWrites(t, at + 1, end, how) ? -1 : end + 1;
  }
  if (next[2]) {
    const from = bare.lastIndexOf("\n", line) + 1;
    const end = k + blockEnd(bare.slice(k, k + SHORT), 0, /^[ \t]*/.exec(bare.slice(from, from + 200))[0].length);
    return end === k + SHORT || !onlyWrites(t, k + next[0].length, end, how) ? -1 : end;
  }
  // (Ruby: up to the `end`, or the `else`, which is on a line of its own)
  const stop = next[3] ? /\n[ \t]*(?:end|else|elsif)\b/.exec(bare.slice(k, k + SHORT)) : null;
  if (stop) return onlyWrites(t, k, k + stop.index) ? k + stop.index : -1;
  // (`if (!good) console.warn("bad");`)
  const from = k + /^\s{0,80}/.exec(bare.slice(k, k + 80))[0].length;
  const to = Math.min(bare.length, from + SHORT);
  const said = writeEnd(t, from, to);
  const answer = said < 0 ? answerEnd(t, from, to) : -1;
  if (answer >= 0) how.answers = true;
  return Math.max(said, answer);
}
/**
 * The `if` that asks for what stands at `i`, [from, to], where every branch of it only writes something down or is
 * empty: `if (!good) console.warn("bad");`, `if ours != theirs { log.Println("bad") }`, `logger.warn "bad" unless good`.
 * So does one that answers and does not leave, where work comes after it: `if (!good) { res.status(401).end(); } await save(order);`.
 * Null where one of them does more.
 */
function idleIf(t, i) {
  const { bare, pair, out } = t;
  // out of the brackets that only group: `if (!(ours === theirs))`
  let open = out[i];
  let at = i;
  for (let n = 0; open >= 0 && bare[open] === "(" && n < 6 && !/[\w$\])]\s*$/.test(bare.slice(Math.max(0, open - 20), open)); n++) [at, open] = [open, out[open]];
  const word = open >= 0 && bare[open] === "(" ? /\b(?:if|elseif|unless)\s*$/.exec(bare.slice(Math.max(0, open - 20), open)) : null;
  let begin;
  let k;
  if (word) {
    if (pair[open] < 0) return null;
    begin = open - word[0].length;
    k = pair[open] + 1;
  } else {
    begin = beginsAt(t, at);
    if (begin < 0) return null;
    const head = bare.slice(begin, at);
    const first = /^\s*(?:else\s+)?(?:if|elif|elsif|unless)\b/.test(head);
    // (up to where the line ends, or the block begins)
    for (k = at; k < bare.length && k < at + SHORT; k++) {
      if (/[([{]/.test(bare[k]) && !(bare[k] === "{" && /[^=(,\s]\s*$/.test(bare.slice(Math.max(0, k - 20), k)))) k = pair[k] < 0 ? bare.length : pair[k];
      else if (bare[k] === ";" && t.go && first) continue;
      else if (/[;\n{]/.test(bare[k]) || (bare[k] === ":" && /\s/.test(bare[k + 1] ?? " ")) || (bare[k] === "e" && /\selse\b/.test(bare.slice(k - 1, k + 5)))) break;
    }
    if (k >= at + SHORT) return null;
    if (!first) {
      // (`logger.warn("bad") unless good`)
      const mark = Math.max(...["if", "unless"].map((w) => head.lastIndexOf(` ${w} `)));
      const said = /^\s*/.exec(head)[0].length;
      return mark > said && /^[;\n]?$/.test(bare[k] ?? "") && onlyWrites(t, begin + said, begin + mark) ? [begin, k] : null;
    }
  }
  if (ENDS_IT.test(bare.slice(begin, k))) return null;
  const how = {};
  let end = branchEnd(t, k, begin, how);
  for (let n = 0; end >= 0 && n < 8; n++) {
    const more = /^[\s;]*(?:(else\s+if|elseif|elif|elsif)\b|else\b)\s{0,40}/.exec(bare.slice(end, end + 300));
    if (!more) return how.answers && !works(t.code.slice(end, functionEnd(t, begin))) ? null : [begin, end];
    const from = end + more[0].length;
    if (!more[1]) end = branchEnd(t, end + more[0].trimEnd().length, begin, how);
    else if (bare[from] === "(" && pair[from] > 0 && /^\s*(?:\{|[\w$])/.test(bare.slice(pair[from] + 1, pair[from] + 80))) end = branchEnd(t, pair[from] + 1, begin, how);
    else {
      const stop = /^[^\n{]{0,400}?(?=\{|:[ \t]*\n|\n)/.exec(bare.slice(from, from + 500));
      end = stop ? branchEnd(t, from + stop[0].length, begin, how) : -1;
    }
  }
  return null;
}

/** The call that writes down what stands at `i`, [from, to], or null: `print("good" if compare_digest(ours, theirs) else "bad")`. */
function writtenIn(t, i) {
  const { bare, pair, out } = t;
  for (let k = out[i], deep = 0; k >= 0 && deep < 8; k = out[k], deep++) {
    const said = bare.slice(Math.max(0, k - 160), k);
    if (bare[k] === "(" && WRITES_DOWN.test(said)) {
      const begin = beginsAt(t, k);
      return begin >= 0 && justSaid(t, k) && /^\s*(?:(?:await|void)\s+)?[\w$.:>()@?-]*\s*$/.test(bare.slice(begin, k)) ? [begin, pair[k] + 1] : null;
    }
    if (bare[k] === "(" ? /[\w$\])]\s*$/.test(said) && !SAME_AGAIN.test(said) : bare[k] === "{" && !/[(,:=[$]\s*$/.test(said)) return null;
  }
  return null;
}
/** Whether nothing is done on the way in what is written down between the brackets at `k`: not `console.log(good || stop())`. */
const justSaid = (t, k) => t.pair[k] - k < SHORT && !ENDS_IT.test(t.bare.slice(k, Math.max(k, t.pair[k]))) && !/&&|\|\||\b(?:and|or)\b|\?[^:]{0,200}\(/.test(t.bare.slice(k, Math.max(k, t.pair[k])));

/** How many functions the place `i` is in, inside this text. */
function functionsAround(t, i) {
  let n = 0;
  for (let k = t.out[i], deep = 0; k >= 0 && deep < 40; k = t.out[k], deep++) if (t.bare[k] === "{" && startsFunction(t, k)) n++;
  // Python: every `def` further left than the line is
  const line = t.def ? t.bare.lastIndexOf("\n", i - 1) + 1 : 0;
  let left = t.def ? /^[ \t]*/.exec(t.bare.slice(line, line + 200))[0].length : 0;
  for (let k = (t.def?.length ?? 0) - 1; k >= 0 && left > 0; k--) if (t.def[k][0] < i && t.def[k][1] < left) (left = t.def[k][1]), n++;
  return n;
}

/** Whether a name is only written down or answered where it stands at `i`: `console.log(good)`, `return Response.json({ ok: good })`. */
function saysOnly(t, i, name, inner) {
  const { bare, out } = t;
  const end = i + name.length;
  const before = bare.slice(Math.max(0, i - 80), i);
  const after = bare.slice(end, end + 80);
  // (a key of the same name, `{ good: 1 }`; `let good = false;` before it; `void good;`, Go's `_ = good`)
  if (/[{,]\s*$/.test(before) && /^\s*:(?!:)/.test(after)) return true;
  if ((/\b(?:let|var)\s+$/.test(before) || /(?:^|[;{}\n])\s*$/.test(before)) && /^\s*(?::\s*\w{1,20}\s*|\s+bool\s*)?(?:=\s*(?:false|False|null|None|nil|undefined|0)\s*)?(?:;|\n)/.test(after) && (/=/.test(/^[^;\n]*/.exec(after)[0]) || /\b(?:let|var)\s+$/.test(before))) return true;
  if (/(?:\bvoid\s+|(?:^|[;{}\n])\s*_\s*=\s*)$/.test(before)) return /^\s*(?:;|\n|$)/.test(after);
  if (idleIf(t, i)) return true;
  // (it stands there as it is, and nothing hangs on it: not `good && save()`, `!good`, `good ? 200 : 401`)
  const plain = /(?:[(,:{[=+]|=>)\s*$/.test(before) && /^\s*(?:[),}\]+;]|\n|$)/.test(after);
  if (!plain && !/[(,+]\s*$|\$\{\s*$/.test(before)) {
    // (Ruby's `logger.info good`)
    const from = beginsAt(t, i);
    return from >= 0 && /^\s*[\w$.:]{1,80}\s+$/.test(bare.slice(from, i)) && WRITES_DOWN.test(bare.slice(from, i)) && /^\s*(?:;|\n|$)/.test(after);
  }
  for (let k = out[i], deep = 0; k >= 0 && deep < 8; k = out[k], deep++) {
    const said = bare.slice(Math.max(0, k - 160), k);
    if (bare[k] === "(") {
      // (in what is written down it may be `good ? "yes" : "no"`)
      if (WRITES_DOWN.test(said)) return justSaid(t, k);
      if (!plain) return false;
      if (ANSWERS_WITH.test(said)) return true;
      if (!SAME_AGAIN.test(said)) return false;
    } else if (!plain && !(bare[k] === "{" && /\$$/.test(said))) return false;
    else if (bare[k] === "{" && !/(?:[(,:=[?$]|\breturn|=>\s*\(|\bH|\bany|\binterface\{\}|\bbool|\bstring)\s*$/.test(said)) return false;
    // (`return { ok: good }`, `render json: { ok: good }`: the answer, but not what a function inside the handler gives back)
    if (/\breturn\s*$|\brender\s+json:\s*$/.test(said)) return !inner && functionsAround(t, i) < 2;
  }
  return false;
}

/** What leaves a place in the code, whoever comes: it goes back, throws, answers or stops. */
const LEAVES = /\b(?:return|throw|raise|abort\w{0,20}|halt|die|exit|reject|panic|next|continue|break|goto|redirect\w{0,12}|render|head|fail)\b|\b(?:res|response|reply)\s{0,4}\.\s{0,4}(?:status|sendStatus|send|end|json|writeHead|code)\b|\bhttp_response_code\b|\bhttp\.Error\b|\bAbort\w{0,20}\s{0,4}\(|\bWriteHeader\b|\bset\s{0,4}\.\s{0,4}status\b/;
/** What only answers, or writes down: nothing is done with what was sent. */
const ANSWERS_ONLY = /^(?:if|else|elif|for|while|switch|catch|except|return|new|status|sendStatus|code|type|send|json|text|end|html|xml|set|header|setHeader|Response|NextResponse|jsonify|\w{0,20}Response|Error|response|respond|respondText|render|head|WriteHeader|Write|JSON|String|Status|SendStatus|H|dict|stringify|dumps|toString|Abort\w{0,20}|abort|log|info|warn|warning|error|debug|trace|print|println|Println|Printf|puts)$/;
/** Whether something is done in a piece of a handler that is more than an answer. */
export const works = (code) => [...code.matchAll(/([\w$]+)[!?]?\s{0,4}\(/g)].some((m) => !ANSWERS_ONLY.test(m[1])) || /\.\s{0,4}(?:create|update|save|insert|delete|destroy|deliver_later|deliver_now|perform_later)\b/.test(code);
/** A line that only reads what was sent, and is no work: `JSON.parse(`, `req.headers.get(`, `request.get_json(`, `$request->input(`. */
const READS_SENT = /\bJSON\s{0,4}\.\s{0,4}parse\s{0,4}\(|\$?\b(?:req|request|headers|headersList)\)?\s{0,4}(?:\.|->)\s{0,4}(?:headers\s{0,4}\.\s{0,4})?(?:get|get_json|input|header)\s{0,4}\(|\bjson\s{0,4}\.\s{0,4}(?:loads|Unmarshal)\s{0,4}\(|\bjson_decode\s{0,4}\(|\bnew\s{1,4}(?:URL|URLSearchParams|Date)\s{0,4}\(|\bDate\s{0,4}\.\s{0,4}now\s{0,4}\(|\brandomUUID\s{0,4}\(|\b\w{1,40}\s{0,4}\.\s{0,4}(?:parse|safeParse)\s{0,4}\(|\b(?:request|req)\s{0,4}(?:\.|->)\s{0,4}(?:args|form|all|query|nextUrl|url)\b[\w$.]{0,40}\s{0,4}\(|\br\s{0,4}\.\s{0,4}(?:Header|URL)\s{0,4}\.\s{0,4}(?:Get|Query)\s{0,4}\(|\bheaders\s{0,4}\(\)|\.\s{0,4}(?:get|Get)\s{0,4}\(\s{0,4}["'](?!http)[\w-]{1,60}["']\s{0,4}\)/g;
/** What was sent, read once more as it came: `JSON.parse(req.body)`, `request.json`. */
const AS_IT_CAME = /\bJSON\s*\.\s*parse\b|\bjson\s*\.\s*loads\b|\bjson_decode\b|\b(?:req|request|ctx|context|c|event)\b[\w$.?() ]{0,40}\.\s*(?:body|json|rawBody|text|data|get_json|params|input)\b|\b(?:raw_?)?[bB]ody\b|\bpayload\b|php:\/\/input|getContent/;
const indentAt = (bare, i) => /^[ \t]*/.exec(bare.slice(bare.lastIndexOf("\n", i - 1) + 1, i + 200))[0].length;

/** The `try` around a place, with what its `catch` does: { from, to, end, caught: [[from, to]] }, or null. */
function tryAround(t, i) {
  const { bare, pair } = t;
  if (t.ruby || (t.def && !/[{}]\s*(?:catch|finally)\b/.test(bare))) {
    // by how deep the lines stand: `try:` and its `except`, `begin` or `def` and its `rescue`
    let line = bare.lastIndexOf("\n", i - 1) + 1;
    let deep = indentAt(bare, i);
    for (let n = 0; line > 0 && deep > 0 && n < 400; n++) {
      line = bare.lastIndexOf("\n", line - 2) + 1;
      const m = /^([ \t]*)(\S[^\n]{0,40})/.exec(bare.slice(line, line + 200));
      if (!m || m[1].length >= deep) continue;
      deep = m[1].length;
      if (!(t.ruby ? /^(?:begin|def)\b/ : /^try\s*:/).test(m[2])) {
        if (/^(?:async\s+)?def\b/.test(m[2])) return null;
        continue;
      }
      const caught = [];
      let to = -1;
      let k = bare.indexOf("\n", line) + 1;
      for (let part = null; k > 0 && k < bare.length; k = bare.indexOf("\n", k) + 1) {
        const l = /^([ \t]*)(\S[^\n]{0,60})/.exec(bare.slice(k, k + 260));
        if (!l || l[1].length > deep) continue;
        const word = l[1].length === deep ? /^(?:except|rescue|else|finally|ensure)\b/.exec(l[2])?.[0] : null;
        if (to < 0) to = k;
        if (part) caught.push([part, k]);
        part = word === "except" || word === "rescue" ? bare.indexOf(t.ruby ? "\n" : ":", k) + 1 : null;
        if (!word) break;
      }
      const end = k > 0 ? k : bare.length;
      return caught.length ? { from: line, to: to < 0 ? end : to, end, caught } : t.ruby && /^def/.test(m[2]) ? null : { from: line, to: end, end, caught };
    }
    return null;
  }
  for (let k = enclosing(t, i, "{"), n = 0; k >= 0 && n < 12; k = enclosing(t, k, "{"), n++) {
    if (!/\btry\s*$/.test(bare.slice(Math.max(0, k - 12), k))) {
      if (startsFunction(t, k)) return null;
      continue;
    }
    const caught = [];
    let end = pair[k] + 1;
    for (let m; end > 0 && caught.length < 12 && (m = /^\s{0,200}(?:catch\s{0,9}(?:\([^()]{0,200}\)\s{0,40})?|(finally)\s{0,40})\{/.exec(bare.slice(end, end + 500))); ) {
      const open = end + m[0].length - 1;
      if (pair[open] < 0) break;
      if (!m[1]) caught.push([open + 1, pair[open]]);
      end = pair[open] + 1;
    }
    return end > 0 ? { from: k, to: pair[k], end, caught } : null;
  }
  return null;
}

/** Where the function around `i` ends, or the text. */
function functionEnd(t, i) {
  if (t.def) return t.bare.length;
  let k = enclosing(t, i, "{");
  while (k >= 0 && !startsFunction(t, k)) k = enclosing(t, k, "{");
  return k >= 0 && t.pair[k] > 0 ? t.pair[k] : t.bare.length;
}

/** Whether a name that is still empty is filled with what was sent, as it came: `if (!event) event = JSON.parse(req.body);`, `verified ?? JSON.parse(body)`, `event = event or json.loads(payload)`. */
function refilled(code, name) {
  const n = `(?<![\\w$.])${name.replace(/[$.]/g, "\\$&")}(?![\\w$])`;
  const alike = [`(?:!|\\bnot\\s{1,4})\\s{0,4}${n}([^{}=]{0,8}\\{?[^{}=]{0,200})${n}\\s{0,4}=(?![=>])([^;\\n]{0,300})`, `${n}\\s{0,4}(?:===?\\s{0,4}(?:null|undefined)|is\\s{1,4}None)([^{}=]{0,8}\\{?[^{}=]{0,200})${n}\\s{0,4}=(?![=>])([^;\\n]{0,300})`, `${n}()\\s{0,9}(?:\\?\\?=?|\\|\\|=?|or\\b)([^;\\n]{0,300})`, `${n}\\s{0,4}\\?\\s{0,4}${n}()\\s{0,9}:([^;\\n]{0,300})`];
  return alike.some((re) => ((m) => !!m && AS_IT_CAME.test(m[2]) && !LEAVES.test(m[1]))(new RegExp(re).exec(code)));
}
/**
 * Whether what throws at `i` stops nobody, and only where that is certain: every `catch` of the `try` around it goes on
 * (`catch (e) { console.log(e.message); }`), there is work after it, and that work does not hang on something that was
 * only set in the `try`: `let event; try { event = constructEvent(...) } catch {} if (event) ...`.
 */
function swallowed(t, i) {
  const { code, bare } = t;
  const r = tryAround(t, i);
  if (!r?.caught.length || r.caught.some(([a, z]) => LEAVES.test(bare.slice(a, z)) && !onlyWrites(t, a, z, {}))) return false;
  const rest = code.slice(r.end, functionEnd(t, r.from));
  if (!works(rest)) return false;
  const given = (a, z) => [...code.slice(a, z).matchAll(/(?:^|[;{}(,\n])\s{0,60}((?:const|let|var|final)\s{1,9})?([$@]{0,2}[A-Za-z_][\w$]{0,60}(?:\.[\w$]{1,60}){0,3})\s{0,4}(?::[ \t]{0,4}[\w.<>[\]| ]{1,60})?=(?![=>~])\s{0,40}([^;\n]{0,300})/g)].slice(0, 60);
  const raw = new Set(given(Math.max(0, r.from - 4_000), r.from).filter((m) => AS_IT_CAME.test(m[3])).map((m) => m[2]));
  for (const [a, z] of r.caught) for (const m of given(a, z)) if (AS_IT_CAME.test(m[3])) raw.add(m[2]);
  // (a name with `const` in the `try` ends there)
  const set = [r, ...r.caught.map(([from, to]) => ({ from, to }))].flatMap(({ from, to }) => given(from, to)).filter((m) => !/^(?:const|let)/.test(m[1] ?? "")).map((m) => m[2]);
  return !set.some((n) => !raw.has(n) && !refilled(rest, n) && new RegExp(`(?<![\\w$.])${n.replace(/[$.]/g, "\\$&")}(?![\\w$])`).test(rest));
}
/**
 * What stands behind a call that throws and lets the request go on, { end, raw }: `.catch((e) => console.error(e))`,
 * and `.catch(() => JSON.parse(body))` (`raw`). `end`: right after its bracket. Null where it throws or answers.
 */
function caughtAt(t, end) {
  const { code, bare, pair } = t;
  const close = bare[end - 1] === "(" ? pair[end - 1] + 1 : 0;
  const m = close > 0 ? /^\s{0,80}(?:\?\.|\.)\s{0,4}catch\s{0,4}\(/.exec(bare.slice(close, close + 120)) : null;
  const open = m ? close + m[0].length - 1 : -1;
  if (open < 0 || pair[open] < 0) return null;
  const does = bare.slice(open + 1, pair[open]);
  if (!/=>|\bfunction\b/.test(does) && !WRITES_DOWN.test(does)) return null;
  if (/\b(?:throw|reject|exit|abort\w{0,20}|redirect\w{0,20}|notFound|panic|next|fail)\b/.test(does)) return null;
  if (STOPS_IT.test(does) && !works(code.slice(pair[open], functionEnd(t, open)))) return null;
  return { end: open + 1, raw: AS_IT_CAME.test(code.slice(open + 1, pair[open])) };
}
/** From where to where a comparison only throws into such a `catch`, or null: `try { if (ours !== theirs) throw new Error("bad"); } catch (e) { console.log(e); }`. */
function thrownAway(t, i) {
  const r = tryAround(t, i);
  // (`assert(ours === theirs)`: what throws may stand before it)
  const from = r ? Math.max(r.from, t.bare.lastIndexOf("\n", i) + 1) : 0;
  const rest = r ? t.bare.slice(from, r.to) : "";
  return /\b(?:throw|raise|assert\w{0,20}|invariant|httpAssert)\b/.test(rest) && !/\breturn\b|\b(?:res|response|reply)\s*\.|\b(?:abort|exit|die|halt|next)\b/.test(rest) && swallowed(t, i) ? [from, r.to] : null;
}

/**
 * The questions of a text, [{ i, cond, yes: [from, to], no: [from, to] | null, end }], in every language: with brackets,
 * by how deep the lines stand, up to an `end`, or behind what is done (`return head(:ok) if good`).
 */
export function questions(t) {
  if (t.asked) return t.asked;
  const { code, bare, pair } = t;
  const out = (t.asked = []);
  // the block or the statement at `k`: [from, to, end]
  const side = (k) => {
    const from = k + /^\s{0,200}/.exec(bare.slice(k, k + 200))[0].length;
    if (bare[from] === "{") return pair[from] < 0 ? null : [from + 1, pair[from], pair[from] + 1];
    for (let i = from; i < Math.min(bare.length, from + SHORT); i++) {
      if (/[([{]/.test(bare[i])) {
        if (pair[i] < 0) return null;
        i = pair[i];
      } else if (bare[i] === ";") return [from, i, i + 1];
      else if (bare[i] === "}" || (bare[i] === "\n" && !/(?:[=+\-*/&|?:,.(]|\breturn)\s*$/.test(bare.slice(from, i).slice(-20)) && !/^\s*[.?:]/.test(bare.slice(i, i + 80)))) return [from, i, i];
    }
    return null;
  };
  for (const m of bare.matchAll(/(?<![\w$.:])(?:if|elif|elsif|elseif|unless)\b(?=[\s(!])/g)) {
    if (out.length > MOST) break;
    let k = m.index + m[0].length;
    k += /^\s{0,40}/.exec(bare.slice(k, k + 40))[0].length;
    const close = bare[k] === "(" ? pair[k] : -1;
    const after = close > 0 ? close + 1 + /^\s{0,200}/.exec(bare.slice(close + 1, close + 201))[0].length : -1;
    const start = bare.lastIndexOf("\n", m.index) + 1;
    const head = bare.slice(Math.max(start, m.index - 300), m.index);
    let [cond, yes, no, end] = [null, null, null, -1];
    if (close > 0 && !t.ruby && !/^(?::(?!:)|[=!<>&|?+*/%.]|and\b|or\b)/.test(bare.slice(after, after + 4)) && !(t.go && bare[after] !== "{")) {
      const s = side(close + 1);
      if (!s) continue;
      [cond, yes, end] = [code.slice(k + 1, close), [s[0], s[1]], s[2]];
      // (`else if (...) { ... } else { ... }`: all of it is the other side)
      const from = end;
      for (let n = 0, more; n < 20 && (more = /^\s{0,200}else\b\s{0,40}(?:(if)\s{0,9}(?=\())?/.exec(bare.slice(end, end + 300))); n++) {
        const at = end + more[0].length;
        const o = side(more[1] ? pair[at] + 1 : at);
        if (!o || (more[1] && pair[at] < 0)) break;
        end = o[2];
      }
      if (end > from) no = [from, end];
    } else {
      // up to the `{`, the `:` or the end of the line
      let z = k;
      for (; z < Math.min(bare.length, k + SHORT); z++) {
        if (bare[z] === "{" && t.go) break;
        if (/[([{]/.test(bare[z])) z = pair[z] > 0 ? pair[z] : bare.length;
        else if (bare[z] === "\n" || (bare[z] === ":" && !t.ruby && /\s/.test(bare[z + 1] ?? " "))) break;
      }
      if (z >= bare.length && !t.ruby) continue;
      cond = code.slice(k, z);
      if (t.go) {
        if (bare[z] !== "{" || pair[z] < 0) continue;
        [yes, end] = [[z + 1, pair[z]], pair[z] + 1];
        const more = /^\s{0,9}else\s{0,9}\{/.exec(bare.slice(end, end + 40));
        const open = more ? end + more[0].length - 1 : -1;
        if (open > 0 && pair[open] > 0) [no, end] = [[open + 1, pair[open]], pair[open] + 1];
        // (`if err := check(r); err != nil {`)
        cond = cond.replace(/^[^;]*;/, "");
      } else if (t.ruby && head.trim() && !/(?:^\s*(?:els)?|=\s*)$/.test(head)) [yes, end] = [[start, m.index], z];
      else {
        const deep = indentAt(bare, m.index);
        // (`if not sig: abort(400)`)
        if (!t.ruby && /^:[ \t]*\S/.test(bare.slice(z, z + 80))) [yes, end] = [[z + 1, bare.indexOf("\n", z) < 0 ? bare.length : bare.indexOf("\n", z)], bare.indexOf("\n", z) < 0 ? bare.length : bare.indexOf("\n", z)];
        else {
          end = z;
          for (let p = z, n = 0; p >= 0 && n < 400; p = bare.indexOf("\n", p + 1), n++) {
            const l = /^([ \t]*)(\S[^\n]{0,20})/.exec(bare.slice(p + 1, p + 200));
            end = p;
            if (l && l[1].length <= deep && l[2][0] !== ")") break;
          }
          yes = [z + 1, end];
        }
        const more = /^\n?[ \t]*(?:else\b[ \t]*:?|(?=(?:elif|elsif)\b))/.exec(bare.slice(end, end + 200));
        if (more && indentAt(bare, end + 1) === deep) {
          const from = end + more[0].length;
          for (let p = bare.indexOf("\n", from), n = 0; p >= 0 && n < 400; p = bare.indexOf("\n", p + 1), n++) {
            const l = /^([ \t]*)(\S[^\n]{0,20})/.exec(bare.slice(p + 1, p + 200));
            end = p;
            if (l && l[1].length <= deep && !/^(?:elif|elsif|else)\b/.test(l[2])) break;
          }
          no = [from, end];
        }
      }
    }
    if (/^unless/.test(m[0])) [yes, no] = [no ?? [yes[1], yes[1]], yes];
    out.push({ i: m.index, cond, at: k, yes, no, end });
  }
  return out;
}

/** One field as it was sent, or a name: `sig`, `req.headers["x-signature"]`, `request.headers.get("X-Signature")`. */
const A_FIELD = "[$@]{0,2}[A-Za-z_][\\w$]{0,60}(?:(?:\\?\\.|\\.|->|::)[A-Za-z_][\\w$]{0,40}|\\??\\.?\\[[^\\][]{0,80}\\]|(?<=(?:get|header|headers|Get|GetHeader|getHeader|Header|input|query|server))\\([^()]{0,80}\\)|(?<=headers)\\(\\)){0,6}";
const EMPTY = "(?:null|undefined|None|nil|NULL|\"\"|''|``|b\"\"|b'')";
const [IS_GONE, IS_THERE] = [
  [`(?:!(?!=)|not\\s+)\\s*(F)(?:\\.length)?`, `(F)\\s*(?:===?|\\bis\\b(?!\\s+not))\\s*${EMPTY}`, `${EMPTY}\\s*===?\\s*(F)`, `typeof\\s+(F)\\s*(?:!==?\\s*["'\`]string["'\`]|===?\\s*["'\`]undefined["'\`])`, `(F)\\.(?:blank|nil|empty)\\?`, `(?:empty|is_null|blank|Array\\.isArray)\\s*\\((F)\\)`, `!\\s*isset\\s*\\((F)\\)`, `(?:len|strlen)\\s*\\((F)\\)\\s*(?:==|<)\\s*[01]`, `(F)\\.length\\s*===?\\s*0`],
  [`(?:!!|Boolean\\s*\\()?\\s*(F)\\)?`, `(F)\\s*(?:!==?|\\bis\\s+not\\b)\\s*${EMPTY}`, `typeof\\s+(F)\\s*===?\\s*["'\`]string["'\`]`, `(F)\\.present\\?`, `isset\\s*\\((F)\\)`, `!\\s*empty\\s*\\((F)\\)`, `(?:len|strlen)\\s*\\((F)\\)\\s*(?:>|!=)\\s*0`],
].map((list) => list.map((re) => new RegExp(`^${re.replace("F", () => A_FIELD)}$`)));
/** The parts of a question, at each `||` or `&&` outside of its brackets: { parts, any }; null where it has both. */
export function partsOf(cond) {
  let c = cond.trim().replace(/\s+then$/, "");
  for (let n = 0; n < 4 && c[0] === "("; n++) {
    let deep = 0;
    let k = 0;
    for (; k < c.length; k++) if (c[k] === "(") deep++;
    else if (c[k] === ")" && --deep === 0) break;
    if (k !== c.length - 1) break;
    c = c.slice(1, -1).trim();
  }
  const parts = [""];
  const by = new Set();
  for (let k = 0, deep = 0; k < c.length; k++) {
    if (/[([{]/.test(c[k])) deep++;
    else if (/[)\]}]/.test(c[k])) deep--;
    const m = deep ? null : /^(?:(\|\||or\b)|&&|and\b)/.exec(c.slice(k, k + 4));
    if (!m || (/\w/.test(m[0]) && /[\w$.]/.test(c[k - 1] ?? " "))) parts[parts.length - 1] += c[k];
    else by.add(m[1] ? "or" : "and"), parts.push(""), (k += m[0].length - 1);
  }
  return by.size > 1 ? null : { parts: parts.map((p) => p.trim()), any: by.has("or") };
}
/** What a question asks when it only asks whether something came: { gone, what: [...] } for `!sig || !at`, `if not sig`, `sig === undefined`; null for any other. */
function asksThere(t, cond, given = null) {
  if (cond.length > 400) return null;
  const all = partsOf(cond);
  if (!all) return null;
  const read = (t.came ??= cameIn(t.code));
  const one = (p, list) => {
    const got = list.map((re) => re.exec(p)?.[1]).find(Boolean);
    return got && (got === given || read.has(got.replace(/^[$@]+/, "")) || /[[(]/.test(got) || /\b(?:headers|query|body|params)\b/.test(got)) ? got : null;
  };
  for (const [list, gone] of [[IS_GONE, true], [IS_THERE, false]]) {
    const what = all.parts.map((p) => one(p, list));
    if (what.every(Boolean) && (gone || !all.any)) return { gone, what };
  }
  return null;
}
/** What only reads a field or gives it another form. */
const READS = /(?:\bheaders?|\.\s*(?:get|header|toString|to_s|trim|strip|toLowerCase|lower|encode|decode|replace|split|slice|at|pop|first)|->\s*(?:header|get|input|query|server)|\bGetHeader|\bHeader\.Get|\bString|\bstr|\bBuffer\s*\.\s*from|\bHeader|\bgetHeader|\bbytes)\s*\(/g;
/** The names a text gives to something as it was sent, without the brackets that only read it: not `good` of `const good = check(req)`. */
function cameIn(code) {
  const out = new Set();
  for (const m of code.matchAll(/(?<![\w$.])[$@]{0,2}([A-Za-z_][\w$]{0,60})\s{0,4}(?::[ \t]{0,4}[\w<>[\]| ]{1,40})?(?::=|=(?![=>~]))(?:[ \t]{0,9}\n[ \t]{0,60})?([^;\n]{0,300})/g)) if ((SENT.test(m[2]) || anyOf(out, m[2])) && !/[=!]==?/.test(m[2]) && !m[2].replace(/\(\s*await\b/g, " ").replace(READS, "").includes("(")) out.add(m[1]);
  for (const m of code.matchAll(/\{([^{}=]{1,300})\}\s{0,4}(?::[^=\n]{1,60})?=\s{0,9}(?:await\s{1,9})?[\w$.?() ]{0,60}\b(?:headers?|query|body|params|json|formData)\b/g)) for (const n of m[1].matchAll(/(?:["'][^"'\n]{1,60}["']\s{0,4}:\s{0,4}|[\w$]{1,60}\s{0,4}:\s{0,4})?([A-Za-z_$][\w$]{0,60})\s{0,9}(?:=[^,]{0,60})?(?:,|$)/g)) out.add(n[1]);
  // (FastAPI: `x_signature: str = Header(None)`)
  for (const m of code.matchAll(/\b([A-Za-z_]\w{0,60})\s{0,3}:\s{0,3}[^=\n]{1,80}?\bHeader\s{0,3}\(/g)) out.add(m[1]);
  return out;
}

/** The header a signature comes in, by its name: `"stripe-signature"`, `"HTTP_X_HUB_SIGNATURE_256"`, FastAPI's `stripe_signature: str = Header()`. */
const SIG_NAME = /["'`](?:HTTP_)?[\w-]{0,40}(?:signature|Signature|SIGNATURE|[hH]mac|HMAC|[-_]sig|[-_]SIG)(?:[-_][\w-]{0,30})?["'`]|\b\w{0,40}(?:signature|hmac)\w{0,20}\s{0,3}:\s{0,3}[^=\n]{1,80}?\bHeader\s{0,3}\(/;
/** What a function gives back, or how it goes on, where all is well. */
const GOES_ON = /^[\s{;]*(?:return\s+)?(?:await\s+)?(?:next\s*\(\s*\)|\$next\s*\(|true\b|True\b)/;
/** `return;` and no more. */
const ONLY_RETURN = /^[\s{;]*return\b\s*(?:null|undefined|None|nil)?[\s;}]*$/;
/** The names a text gives to a signature that came with the request. */
function sigNames(t) {
  if (t.sigs) return t.sigs;
  const names = (t.sigs = namesFor(t.code, SIG_NAME));
  for (const m of t.code.matchAll(/["'`][\w-]{0,40}(?:signature|hmac)[\w-]{0,20}["'`]\s{0,4}:\s{0,4}([A-Za-z_$][\w$]{0,60})|\b(\w{0,40}(?:signature|hmac)\w{0,20})\s{0,3}:\s{0,3}[^=\n]{1,80}?\bHeader\s{0,3}\(/gi)) names.add(m[1] ?? m[2]);
  return names;
}
/** The two sides of `sig ? check(sig) : JSON.parse(body)` around `i`, and Python's `check(sig) if sig else json.loads(body)`: { cond, yes, no, end }, or null. */
function choiceAt(t, i, end) {
  const { code, bare, pair } = t;
  const close = bare[end - 1] === "(" && pair[end - 1] > 0 ? pair[end - 1] + 1 : -1;
  if (close < 0) return null;
  const py = t.def && !t.ruby ? /^\s{0,20}if\s([^\n]{1,200}?)\selse\s([^\n]{1,300})/.exec(code.slice(close, close + 600)) : null;
  if (py) return { cond: py[1], yes: code.slice(i, close), no: py[2], end: close + py[0].length };
  // back to the `?`, and to where what is asked begins
  const back = (from, sign) => {
    for (let k = from - 1; k >= Math.max(0, from - 600); k--) {
      if (/[)\]}]/.test(bare[k])) k = pair[k] < 0 ? -1 : pair[k];
      else if (/[;([{]/.test(bare[k]) || (bare[k] === "=" && !/[=!<>]/.test(bare[k - 1]) && !/[=>]/.test(bare[k + 1])) || (/\s/.test(bare[k]) && /\breturn$/.test(bare.slice(Math.max(0, k - 8), k)))) return sign ? -1 : k + 1;
      else if (sign && bare[k] === sign && bare[k - 1] !== sign && !/[?.:]/.test(bare[k + 1])) return k;
    }
    return -1;
  };
  const from = receiver(t, i);
  const colon = back(from, ":");
  const mark = back(colon > 0 ? colon : from, "?");
  const begin = mark > 0 ? back(mark, "") : -1;
  if (begin < 0) return null;
  let stop = close;
  const until = (sign) => {
    for (; stop < Math.min(bare.length, close + 600); stop++) {
      if (/[([{]/.test(bare[stop])) stop = pair[stop] < 0 ? bare.length : pair[stop];
      else if (/[;)\]}]/.test(bare[stop]) || bare[stop] === sign) return stop;
    }
    return stop;
  };
  if (colon > 0) return { cond: code.slice(begin, mark), yes: code.slice(mark + 1, colon), no: code.slice(colon + 1, close), end: until("") };
  const other = until(":");
  if (bare[other] !== ":") return null;
  stop++;
  return { cond: code.slice(begin, mark), yes: code.slice(mark + 1, other), no: code.slice(other + 1, until("")), end: stop };
}
/** What a name holds that nobody has set yet: `let event = null`, `valid = False`. */
const UNSET = /^\s{0,9}(null|undefined|None|nil|NULL|false|False)\s{0,9}(?:as\b|[,;#)]|\/\/|$)/;
/** Where one side of a question stops the function it stands in, whatever else is asked there: `{ log("no"); return; }`, and not `{ if (strict) return; }`. */
export const stopsIn = (t, q, side) => [...t.bare.slice(...side).matchAll(/\b(?:return|throw|raise|abort|halt|die|exit)\b/g)].map((m) => side[0] + m.index).filter((k) => !questions(t).some((o) => o.i > q.i && o.i < side[1] && [o.yes, o.no].some((r) => r && k >= r[0] && k < r[1])));
/** Work that is no call, or one with the name of an answer: `sql`UPDATE ...``, `kv.set(id, 1)`, `inngest.send(...)`, `paid[id] = true`, `PayJob.perform_async id`, `order.paid!`. */
const DOES_MORE = /[\w$]`|(?<![\w$.)])(?!(?:res|response|reply|headers|w|(?:c|ctx)\.(?!env))\b)[\w$]{1,40}(?:\??\.[\w$]{1,40}){0,4}\.(?:set|send)\s{0,4}\(|(?<![\w$])(?!(?:\w{1,40}\.){0,3}headers\b)(?:[\w$]{1,40}\.){0,3}[\w$]{1,40}\[(?:[^\][\n]|\[[^\][\n]{0,40}\]){1,80}\]\s{0,4}(?:\.[\w.]{1,60}\s{0,4})?[-+*|&?]{0,2}=(?![=>~])/;
/** The same in Ruby, where a call needs no brackets. */
const RUBY_MORE = /\.\s{0,4}(?:perform_async|call)\b|\.(?!permit!|require!|force_encoding)\w{1,60}!(?!=)/;
/** Whether something is done in a piece of a handler: `code` with its strings, `bare` the same without them. */
const worksOrMore = (t, code, bare) => works(code) || DOES_MORE.test(bare) || (!!t.ruby && RUBY_MORE.test(bare));
/**
 * Whether the work after a question hangs on a name that is empty for whoever is not on its `came` side:
 * `let event = null; if (sig) { event = constructEvent(...) }` and then `if (!event) return 400`, `if (event) { ... }` or
 * `switch (event.type)`. Only where that is certain. `on`: whether a text goes on, as in `letsUnsigned`.
 */
function hangsOn(t, q, came, gone, is, on) {
  const { code, bare, pair } = t;
  const last = Math.max(q.end, functionEnd(t, q.i));
  // whether a place is reached by everybody who is through with the question (what is in a `try` is, too)
  const straight = (i) => {
    if (enclosing(t, i, "(") > q.i) return false;
    let deep = indentAt(bare, i);
    if (t.def || t.ruby) return bare.slice(q.i, i).split("\n").slice(1, -1).reverse().every((l) => ((n) => !l.trim() || n >= deep || (/^\s*(?:try\s*:|begin\b)/.test(l) && ((deep = n), true)))(/^[ \t]*/.exec(l)[0].length));
    let block = enclosing(t, i, "{");
    while (block > q.i && /\btry\s*$/.test(bare.slice(Math.max(0, block - 8), block))) block = enclosing(t, block, "{");
    return block < q.i && (block < 0 || pair[block] > q.i);
  };
  return [...new Set([...code.slice(...came).matchAll(/(?:^|[;{}(,\n])\s{0,60}([$@]{0,2}[A-Za-z_][\w$]{0,60})\s{0,4}=(?![=>~])/g)].map((m) => m[1]))].slice(0, 9).some((name) => {
    const n = `(?<![\\w$.])${name.replace(/[$.]/g, "\\$&")}(?![\\w$])`;
    // what it holds before: nothing, wherever it is set
    const had = [...code.slice(0, q.i).matchAll(new RegExp(`${n}\\s{0,4}(?::[^=;\\n]{0,100}|\\bbool\\s{0,4})?=(?![=>~])([^;\\n]{0,80})`, "g"))].map((m) => UNSET.exec(m[1])?.[1]);
    const was = had.length ? had.at(-1) : t.go && new RegExp(`\\bvar\\s{1,4}${n}\\s{1,4}bool\\s{0,4}[;\\n]`).test(code.slice(0, q.i)) ? "false" : new RegExp(`\\b(?:let|var)\\s[\\w$, ]{0,80}${n}\\s{0,4}(?::[^=;\\n]{1,100})?[;,\\n]`).test(code.slice(0, q.i)) && !t.go ? "undefined" : null;
    if (!was || had.some((v) => !v)) return false;
    // (`else { event = JSON.parse(body) }`, `event ??= JSON.parse(body)`: it is set for the others too)
    const again = new RegExp(`${n}\\s{0,4}(?::[^=;\\n]{1,100}|\\?\\?|\\|\\||[:|&+])?=(?![=>~])|${n}\\s{0,4}\\)?\\s{0,4}=>`);
    if ((gone && again.test(bare.slice(...gone))) || again.test(bare.slice(q.end, last))) return false;
    const none = /^(?:null|undefined|None|nil|NULL)$/;
    // (`const status = ok ? 200 : 400`, and then `if (status !== 200) return`)
    const picks = [...code.slice(q.end, last).matchAll(new RegExp(`(?:const|let|var)\\s{1,4}([\\w$]{1,60})\\s{0,4}=\\s{0,4}${n}\\s{0,4}\\?\\s{0,4}(\\w{1,40})\\s{0,4}:\\s{0,4}(\\w{1,40})\\s{0,4}[;\\n]`, "g"))];
    // what a question says of it while it is empty: true, false, or null where that is not known
    const says = (part) => {
      const [, one, sign, held] = /^([\w$]{1,60})\s{0,4}(===?|!==?)\s{0,4}(\w{1,40})$/.exec(part) ?? [];
      const pick = picks.find((m) => m[1] === one && m[2] !== m[3] && (held === m[2] || held === m[3]));
      if (pick) return (held === pick[3]) === (sign[0] === "=");
      const m = new RegExp(`^${n}\\s{0,4}(===?|!==?|is\\s{1,4}not\\b|is\\b)\\s{0,4}(null|undefined|None|nil|NULL|true|True|false|False)$`).exec(part);
      const as = (list) => !/=|\bis\b/.test(part) && list.some((re) => re.exec(part)?.[1] === name);
      if (!m) return as(IS_GONE) || new RegExp(`^!\\s{0,4}${n}\\?\\.[\\w$.?]{1,80}$`).test(part) ? true : as(IS_THERE) || new RegExp(`^${n}\\?\\.[\\w$.?]{1,80}(?:\\s{0,4}===?\\s{0,4}["'\`][^"'\`]{1,80}["'\`])?$`).test(part) ? false : null;
      const same = m[2] === was || (none.test(m[2]) && none.test(was) && m[1].length === 2) ? true : /^true$/i.test(m[2]) || none.test(m[2]) !== none.test(was) || /^[=!]==$/.test(m[1]) ? false : null;
      return same === null ? null : same !== /^(?:!|is\s)/.test(m[1]);
    };
    const all = questions(t).filter((o) => o.i >= q.end && o.i < last).flatMap((o) => {
      const parts = partsOf(o.cond);
      const got = parts?.parts.map(says) ?? [];
      const v = got.includes(parts?.any) ? parts.any : got.length === 1 ? got[0] : null;
      return v === null || v === undefined ? [] : [{ i: o.i, does: v ? o.yes : o.no, not: [v ? o.no : o.yes, got.length === 1 && [o.i, o.at + o.cond.length]].filter(Boolean) }];
    });
    // (`switch (event.type)`, `const order = event.data.object`: nothing has no fields)
    if (none.test(was) && !t.go && !t.ruby && name[0] !== "$") for (const m of bare.slice(q.end, last).matchAll(new RegExp(`(?<=[;{}\\n]\\s{0,60})(?:(?:if|switch)\\s{0,4}\\(\\s{0,4}|(?:if|match)\\s{1,4}|(?:const|let|var)\\s[^=;\\n]{1,120}=\\s{0,4}|\\w{1,60}\\s{0,4}=\\s{0,4})?${n}(?:\\.(?!\\.)|\\[)`, "g"))) all.push({ i: q.end + m.index, falls: true });
    if (none.test(was) && !t.go && !t.ruby && !t.def && name[0] !== "$") for (const m of bare.slice(q.end, last).matchAll(new RegExp(`(?<=[;{}\\n]\\s{0,60})(?:const|let|var)\\s{0,4}\\{[^{}=;]{1,120}\\}\\s{0,4}=\\s{0,4}${n}\\s{0,4}(?:[;\\n]|as\\b)`, "g"))) all.push({ i: q.end + m.index, falls: true });
    let end = last;
    const left = [];
    const unseen = (i) => i >= end || left.some(([a, z]) => i >= a && i < z);
    for (const o of all.sort((a, b) => a.i - b.i)) {
      if (unseen(o.i)) continue;
      left.push(...(o.not ?? []));
      const stop = o.falls ? o.i : o.does ? stopsIn(t, o, o.does).find((k) => !on(bare.slice(k, o.does[1]))) : undefined;
      if (stop === undefined || !straight(o.i)) continue;
      const thrown = o.falls || /^(?:throw|raise|abort)/.test(bare.slice(stop, stop + 9));
      const r = thrown ? tryAround(t, stop) : null;
      // (thrown into a `catch` that goes on: what stands after it is done all the same)
      if (r?.caught.length) left.push([stop, r.to]), (end = r.caught.every(([a, z]) => LEAVES.test(bare.slice(a, z))) ? r.end : end);
      else end = thrown ? stop : o.does[1];
    }
    let [rest, said] = ["", ""];
    for (let i = q.end; i < end; i++) if (!left.some(([a, z]) => i >= a && i < z)) (rest += code[i]), (said += bare[i]);
    return is ? end < last || (is === "front" && /\bnext\s*\(/.test(bare.slice(q.end, last)) && !/\bnext\s*\(/.test(rest)) : !worksOrMore(t, rest.replace(READS_SENT, "("), said);
  });
}
/**
 * Whether a request without a signature is let through where one with a wrong signature is not: `if (sig) { check(sig) }`
 * and the work after it, `if (!sig) console.warn("none"); else check(sig);`, `if (sig && sig !== ours) return 401`,
 * `secret && sig ? check(sig) : JSON.parse(body)`. Only where that is certain: false where one that is missing is asked
 * for anywhere. `at`: the places of the checks; `is`: what kind of function of the project it is (`kindOf`), "front" for
 * one that stands in front, null for the handler; `given`: the name it is given the signature by, if it is one.
 */
function letsUnsigned(t, at, is = null, given = null) {
  if (!at.length || (!given && !SIG_NAME.test(t.code))) return false;
  const { code, bare } = t;
  const names = sigNames(t);
  const signs = (what) => what.some((w) => w === given || names.has(w) || names.has(w.replace(/^[$@]+/, "")) || SIG_NAME.test(w));
  const about = (cond) => asksThere(t, cond, given);
  // whether a request without one is on the `yes` side for sure, or on the `no` side: `!sig || !secret`, `sig && secret`
  const side = (cond) => {
    const all = partsOf(cond);
    const got = all?.parts.map(about).find((w) => w && signs(w.what) && (all.parts.length < 2 || w.gone === all.any));
    return got ? (got.gone ? "yes" : "no") : null;
  };
  const all = questions(t).map((q) => ({ ...q, there: about(q.cond) }));
  const within = (i, r) => !!r && i >= r[0] && i < r[1];
  let open = false;
  // (Go: `return nil` of a function that gives back an error)
  const goErr = is === "gives" && t.go && /^\([^{}]{0,400}?\)\s{0,4}(?:error|\([^()]{0,200}\berror\))\s{0,4}\{/.test(bare);
  // (`if (!sig) return;` in a function that throws, and whose answer nobody can ask for; in Ruby in front of an action)
  const on = (left) => (goErr && /^[\s{;]*return\s+(?:[^,;\n]{1,80},\s*)?nil\b/.test(left)) || GOES_ON.test(left.replace(/^[\s{;]*(?:[\w$.]{1,60}\s{0,4}\([^()\n]{0,200}\)\s{0,4}(?:;|\n)\s{0,40}){1,3}/, (said) => (WRITES_DOWN.test(said.slice(0, said.indexOf("(")).replace(/^[\s{;]*/, "")) ? "" : said))) || ((is === "front" && t.ruby) || (is === "stops" && !t.ruby && !/\breturn\b[ \t]*[^\s;}]|\bnext\s*\(/.test(bare.replace(/\breturn\s+(?:null|undefined|None)\b/g, ""))) ? ONLY_RETURN.test(left) : false);
  // what comes after a question, for one who sent none
  const past = (end) => {
    const rest = bare.slice(end, end + 4_000);
    if (is === "gives") return GOES_ON.test(rest.replace(/^[\s}]+/, ""));
    if (/^[\s;}]*(?:return\s+(?:false|False|null|None|nil|0|undefined)\b|throw|raise|abort|head|render|(?:res|response|reply|c|ctx)\s*\.\s*(?:status|sendStatus|send|code|json|text)\b)/.test(rest)) return false;
    return is === "stops" || is === "front" || worksOrMore(t, code.slice(end), rest);
  };
  for (const q of all) {
    const sure = q.there && signs(q.there.what) ? (q.there.gone ? "yes" : "no") : side(q.cond);
    if (sure) {
      const [gone, came] = sure === "yes" ? [q.yes, q.no] : [q.no, q.yes];
      const left = gone && bare.slice(...gone);
      if (left && LEAVES.test(left)) {
        // (`if (!sig) return next();`)
        if (!is || !on(left)) return false;
        open ||= at.some((i) => i > q.i);
        continue;
      }
      if (at.some((i) => within(i, came)) && past(q.end) && (is === "gives" || !hangsOn(t, q, came, gone, is, on))) open = true;
      if (q.there) continue;
    } else if (!q.there && LEAVES.test(bare.slice(...q.yes)) && partsOf(q.cond)?.parts.some((p) => ((w) => w?.gone && signs(w.what))(about(p))) && !on(bare.slice(...q.yes))) return false;
    // `if (sig && !same(sig, ours)) return 401`
    const parts = at.some((i) => i >= q.at && i < Math.max(q.at + q.cond.length, q.yes[0])) ? partsOf(q.cond) : null;
    if (!parts || parts.any || parts.parts.length < 2) continue;
    const there = about(parts.parts[0]);
    const no = bare.slice(...q.yes);
    if (there && !there.gone && signs(there.what) && LEAVES.test(no) && !GOES_ON.test(no) && !works(code.slice(...q.yes)) && past(q.end)) open = true;
  }
  for (const i of open ? [] : at.slice(0, 20)) {
    // `return !sig || ours === sig;`
    let k = i;
    while (t.out[k] >= 0 && bare[t.out[k]] !== "{") k = t.out[k];
    const begin = beginsAt(t, k);
    const say = begin < 0 ? null : /^\s*(?:return\b|(?:(?:const|let|var)\s+)?[\w$]{1,60}\s*(?::[^=\n]{1,40})?:?=(?!=))/.exec(bare.slice(begin, begin + 200));
    const from = say ? begin + say[0].length : -1;
    const any = say && from <= i ? partsOf(code.slice(from, i + /^[^;\n]{0,300}/.exec(bare.slice(i))[0].length)) : null;
    if (any?.any && any.parts.slice(0, -1).some((p) => ((w) => w?.gone && signs(w.what))(about(p))) && !/^\s*(?:!|not\b)|[^=!]!==?/.test(any.parts.at(-1))) return true;
    // `const event = sig ? check(sig) : JSON.parse(body);`
    if (is === "gives") continue;
    const c = choiceAt(t, i, /^[^\n(]{0,120}\(/.test(bare.slice(i, i + 130)) ? bare.indexOf("(", i) + 1 : i);
    const sure = c && side(c.cond);
    if (sure && AS_IT_CAME.test(c[sure]) && past(c.end)) open = true;
  }
  return open;
}

/** The name that a function of the project gives to what stands at `i` in the call whose bracket opens at `open`: `sig` of `check(body, sig) {...}`; "" where it takes no such thing, null when that is not clear. */
function takenAs(t, open, i, fn) {
  const args = argsIn(t, open);
  const n = args.findIndex(([a, z]) => i >= a && i < z);
  if (n < 0) return null;
  const params = (fn.params || (t.ruby ? (/^\s{0,4}\(([^()]{0,300})\)/.exec(fn.u.code.slice(fn.from, fn.from + 320))?.[1] ?? "") : "")).trim();
  const own = [];
  for (let k = 0, deep = 0, from = 0; k <= params.length; k++) {
    if (/[([{<]/.test(params[k] ?? "")) deep++;
    else if (/[)\]}>]/.test(params[k] ?? "") && params[k - 1] !== "=") deep--;
    if (k === params.length || (params[k] === "," && !deep)) own.push(params.slice(from, k).trim()), (from = k + 1);
  }
  if (/^(?:self|cls|this\s*:.*)$/.test(own[0] ?? "")) own.shift();
  const nameOf = (p) => (/\.php$/.test(fn.u.file) ? /\$\w+/.exec(p)?.[0] : /^(?:@\w+\([^()]*\)\s*)?(?:(?:public|private|protected|readonly)\s+)*([\w$]+)/.exec(p)?.[1]) ?? null;
  // Python's `check(body, signature=sig)` and Ruby's `signature: sig`
  const [a, z] = args[n];
  const word = /^\s*(\w+)\s*(?:=(?!=)|:(?!:))/.exec(t.code.slice(a, z));
  if (word && (t.def || t.ruby)) return own.some((p) => nameOf(p) === word[1]) ? word[1] : null;
  if (/^\s*(?:\.\.\.|\*)/.test(t.code.slice(a, z)) || own.slice(0, n + 1).some((p) => /^(?:\.\.\.|\*)/.test(p))) return null;
  if (n >= own.length) return own.some((p) => !p) || own.length ? "" : null;
  // `check({ body, signature: sig })` and `function check({ body, signature })`
  const at = a + t.bare.slice(a, z).search(/\S/);
  if (t.bare[at] === "{") {
    const field = argsIn(t, at).find(([c, d]) => i >= c && i < d);
    const key = field && /^\s*([\w$]+)\s*(?::|$)/.exec(t.code.slice(...field))?.[1];
    if (!key || own[n][0] !== "{") return null;
    const it = new RegExp(`(?:^\\{|,)\\s*${key.replace(/\$/g, "\\$&")}\\s*(?::\\s*([\\w$]+))?\\s*(?=[,}=])`).exec(own[n]);
    return it ? (it[1] ?? key) : "";
  }
  return own[n][0] === "{" || own[n][0] === "[" ? null : nameOf(own[n]);
}
/** Whether a function of the project does nothing with what it is given as `name` but write it down or ask whether it is there: `return Boolean(signature);`. Only where that is certain. */
function ignores(x, fn, name) {
  if (name === null) return false;
  if (!name) return !/\barguments\b/.test(fn.u.bare.slice(fn.from, fn.to));
  const h = pieceOf(x, [fn], 1);
  const { bare, pair } = h;
  if (bare.length > 60_000) return false;
  const first = bare.indexOf("(");
  const from = first >= 0 && pair[first] > 0 && bare.slice(first, pair[first]).includes(name) ? pair[first] : 0;
  let n = 0;
  for (const m of bare.matchAll(new RegExp(`(?<![\\w$.])${name.replace(/\$/g, "\\$&")}(?![\\w$])`, "g"))) {
    if (m.index < from) continue;
    const before = bare.slice(Math.max(0, m.index - 60), m.index);
    const after = bare.slice(m.index + name.length, m.index + name.length + 60);
    const there = /(?:!|\bnot\s+|(?<![\w$.])(?:Boolean|bool|len|strlen|isset|empty|is_null)\s*\(\s*|\btypeof\s+)$/.test(before) || /^\s*(?:(?:\?\.|\.)length\b|[!=]==?\s*(?:null|undefined|None|nil|""|''|``)|is\s+(?:not\s+)?None\b)/.test(after);
    const plain = /(?:\breturn|=>|&&|\|\||\band|\bor|(?:\bif\s*|[^\w$\s]\s*|\breturn\s*)\()\s*$/.test(before) && /^\s*(?:;|\n|$|&&|\|\||\)|\}|:|(?:and|or)\b)/.test(after);
    if (n++ > 20 || !(there || plain || saysOnly(h, m.index, name, false))) return false;
  }
  return true;
}
/**
 * Whether a function of the project that checks at one of the places `at` lets a request without a signature through, by
 * the name that it is given the signature by: `if (!signature) return true;`.
 */
function helperSkips(t, at, given = null, deep = 0) {
  if (!t.x || deep > 2) return false;
  const names = sigNames(t);
  for (const [name, { is, fn }] of t.near) {
    if (is !== "gives" && is !== "stops") continue;
    for (const i of at) {
      if (!t.code.startsWith(name, i)) continue;
      const open = t.bare.indexOf("(", i + name.length);
      if (open < 0 || open > i + name.length + 90) continue;
      for (const [a, z] of argsIn(t, open)) {
        const it = [...t.code.slice(a, z).matchAll(/(?<![\w$.])[$@]{0,2}[A-Za-z_][\w$]*/g)].find((m) => m[0] === given || names.has(m[0].replace(/^[$@]+/, "")) || names.has(m[0]))?.index ?? t.code.slice(a, z).search(SIG_NAME);
        const as = it < 0 ? null : takenAs(t, open, a + it, fn);
        if (!as) continue;
        const h = pieceOf(t.x, [fn], deep + 1);
        const { list, sure } = checksIn(h);
        const its = [...list.filter((o) => !o.idle), ...sure].map((o) => o.i);
        if (letsUnsigned(h, its.length ? its : [h.code.length], is, as) || helperSkips(h, its, as, deep + 1)) return true;
      }
    }
  }
  return false;
}
/** Whether a handler turns away whoever sends no signature: `if (!sig) return res.status(400).end();`. */
function wantsOne(t) {
  const names = sigNames(t);
  return questions(t).some((q) => LEAVES.test(t.bare.slice(...q.yes)) && partsOf(q.cond)?.parts.some((p) => ((w) => w?.gone && w.what.some((o) => names.has(o.replace(/^[$@]+/, "")) || SIG_NAME.test(o)))(asksThere(t, p))));
}

/**
 * Whether a handler compares what was sent and then takes no notice, and only where that is certain: what the comparison
 * gives goes to a plain name on that line (`const good = timingSafeEqual(...)`) or to nothing, and every other place with
 * that name writes it down or puts it in the answer. False where any of its comparisons may decide something, where a
 * library or another function may check, and where there is none in its own text. `bare`: the same text without what its
 * strings say.
 */
export function unheeded(code, bare = code, helper = false, t = bracketsOf(code, bare)) {
  if (code.length > 60_000) return false;
  const all = holds(t);
  if (!all?.length || all.length > 40) return false;
  const gone = [];
  const names = new Map();
  let asSent = null;
  for (const { i, end: open, plain, left, right, idle: thrown, valid } of all) {
    // `if (!timingSafeEqual(ours, theirs)) console.warn("bad signature");`, `console.log(ours === theirs)`
    const idle = thrown ?? thrownAway(t, i) ?? idleIf(t, i) ?? writtenIn(t, i);
    if (idle) {
      gone.push(idle);
      continue;
    }
    // out of the brackets that only group: `sig && (await verifyKey(body, sig, key))`
    let at = i;
    let past = -1;
    for (let o = t.out[i], n = 0; !plain && o >= 0 && bare[o] === "(" && n < 4 && !/[\w$\])]\s*$/.test(bare.slice(Math.max(0, o - 20), o)) && /^\s*(?:await\s+)?(?:[\w$]+(?:\.|::|->))*\s*$/.test(bare.slice(o + 1, at)); n++) [at, past, o] = [o, t.pair[o], t.out[o]];
    let begin = beginsAt(t, at);
    // (`const { valid } = ...`: the brackets of the names are no end of a line)
    const before = begin > 0 && bare[begin - 1] === "}" && /^\s*=(?![=>])/.test(bare.slice(begin, i)) ? /\b(?:const|let|var)\s*$/.exec(bare.slice(Math.max(0, t.pair[begin - 1] - 12), Math.max(0, t.pair[begin - 1]))) : null;
    if (before) begin = t.pair[begin - 1] - before[0].length;
    let end = open;
    if (!plain) end = t.pair[open - 1] > 0 ? t.pair[open - 1] + 1 : bare[open - 1] === "(" ? -1 : open;
    else end += /^[^;\n]{0,300}/.exec(bare.slice(open))[0].length;
    if (past > 0 && !bare.slice(end, past).trim()) end = past + 1;
    if (begin < 0 || end <= i || end < past) return false;
    const rest = bare.slice(end, end + 300);
    // (nothing after it on the line, nor on the next one: `? save() : null`, `|| stop()`, `or die()`)
    if (!/^[ \t]*(?:[=!]==?[ \t]*(?:[01]|[tT]rue|[fF]alse)\b)?[ \t]*(?:;|\n|$)/.test(rest) || /^[^;\n]*\n\s*(?:&&|\|\||[?.:+]|(?:and|or)\b)/.test(rest)) return false;
    if (plain && /[?&|]|=>|\b(?:and|or|if|unless|else|for)\b/.test(bare.slice(open, end).replace(/\?\?|\?\./g, ""))) return false;
    const head = bare.slice(begin, at);
    // (Go's `_ = hmac.Equal(ours, theirs)`)
    if (!plain && /^\s*(?:(?:await|void)\s+|(?:\w+,\s*)?_\s*:?=\s*)?(?:[\w$]+(?:\.|::|->|\\)|\\)*\s*$/.test(head)) {
      // (the last line of a Ruby block is what it gives)
      if (/^\s*(?:end\b|\}|else\b|els?if\b|when\b|rescue\b|ensure\b)/.test(rest) || (helper && t.ruby && !rest.trim())) return false;
      gone.push([begin, end]);
      continue;
    }
    // `const { valid, topic } = await shopify.webhooks.validate(...)`
    const fields = !plain && /^\s*(?:const|let|var)\s*\{([^{}]{1,200})\}\s*=\s*(?:await\s+)?(?:[\w$]+\.)*\s*$/.exec(head)?.[1];
    if (fields) {
      const field = fields.split(",").map((f) => /^\s*([\w$]+)\s*(?::\s*([\w$]+))?/.exec(f)).find((f) => f && TRUTH.test(f[1]));
      if (!field && !valid) return false;
      gone.push([begin, end]);
      if (field) names.set(field[2] ?? field[1], [helper || functionsAround(t, i) > 1, Infinity]);
      continue;
    }
    // (Go: `event, err := webhook.ConstructEvent(...)`, where the last of them says whether it went well)
    const to = (t.go ? /^\s*(?:(var)\s+)?(?:\w{1,60}\s*,\s*){1,3}(\w{1,60})\s*(:=|=(?!=))/.exec(head) : null) ?? /^\s*(?:(const|let|var|final)\s+)?(\$?[A-Za-z_][\w$]{0,60})(?:\s*:\s*[\w$<>[\]| .]{1,60}|\s+bool)?\s*(:=|=(?![=>~]))/.exec(head);
    if (!to) return false;
    // (`ours.length === theirs.length && timingSafeEqual(ours, theirs)`: what comes before it only looks)
    const given = head.slice(to[0].length).replace(/\b(?:len|strlen|Boolean|bool|isset|is_string)\s*\([^()]*\)/g, "0");
    const parts = given.split(/&&|\band\b/);
    if (parts.slice(0, -1).some((p) => /[()]/.test(p)) || /\|\||\bor\b|\bif\b|\bunless\b|\bfor\b|=>|\b(?:function|lambda|fn)\b|(?<![=!<>])=(?!=)|\?(?![?.])(?<!\?\?)/.test(given)) return false;
    if (!plain && !/^\s*(?:await\s+)?(?:!|not\s+){0,2}\s*(?:await\s+)?(?:[\w$]+(?:\.|::|->|\\)|\\)*\s*$/.test(parts.at(-1).replace(/^\s*\$this/, "this"))) return false;
    // (`price.lookup_key === PRO_LOOKUP_KEY`: nobody sent it)
    if (plain && !(asSent ??= sentIn(code))(left) && !asSent(right)) continue;
    // (a name of the file, or one that nobody declared: another function may ask for it)
    const name = to[2];
    if (!to[1] && to[3] === "=" && name[0] !== "$" && !t.go && /\b(?:const|let|var|function)\b|=>|:=/.test(bare) && !new RegExp(`\\b(?:let|var)\\s+${name.replace(/\$/g, "\\$&")}(?![\\w$])`).test(bare)) return false;
    gone.push([begin, end]);
    // (Go gives every error the same name: up to where the next one is put in it)
    const next = t.go ? bare.slice(end).search(new RegExp(`(?<![\\w.])${name}\\s*(?:,\\s*\\w+\\s*)?:?=(?!=)`)) : -1;
    names.set(name, [(names.get(name)?.[0] ?? helper) || functionsAround(t, i) > 1, next < 0 ? Infinity : end + next, t.go ? end : 0]);
  }
  return gone.length > 0 && [...names].every(([name, [inner, until, from]]) => onlySaid(t, name, gone, inner, from, until)) && !asksOtherwise(t, gone);
}

/** Whether every place with this name between two places, but for those in `gone`, writes it down or puts it in the answer. */
function onlySaid(t, name, gone, inner, from = 0, until = Infinity) {
  let n = 0;
  // (`head :ok` is no use of `ok`)
  for (const m of t.bare.matchAll(new RegExp(`(?<![\\w$.${t.ruby ? ":" : ""}])${name.replace(/\$/g, "\\$")}(?![\\w$])`, "g"))) {
    if (m.index < from || m.index >= until || gone.some(([a, z]) => m.index >= a && m.index < z)) continue;
    if (n++ > 60 || !saysOnly(t, m.index, name, inner)) return false;
  }
  return true;
}

/** An answer that is given to somebody who may not come in. */
const TURNED_AWAY = /\b40[13]\b|[Uu]nauthori[sz]ed|UNAUTHORIZED|[Ff]orbidden|FORBIDDEN|UNAUTHENTICATED|AccessDenied/;
/** What only gives a thing another form, makes a digest with it, reads it or hands it on: `Buffer.from(sig, "hex")`, `mac.update(body)`. */
const NO_QUESTION = /^(?:if|elif|elseif|unless|while|for|switch|catch|return|and|or|not|from|concat|String|str|strval|repr|bytes?|bytearray|Boolean|bool|Number|int|\w{0,20}(?:[eE]ncode|[dD]ecode)\w{0,20}|fromHex|toHex|hex|toString|to_s|createHmac|createHash|[nN]ew|update|[wW]rite|digest|hexdigest|Sum|hash_hmac|hmac\w{0,10}|HMAC|sha\w{0,10}|md5|[tT]rim\w{0,10}|l?r?strip|slice|substr\w{0,6}|split|[rR]eplace\w{0,5}|to(?:Lower|Upper)Case|lower|upper|[gG]et|[hH]eaders?|GetHeader|Values|param|query|cookies?|input|len|strlen|isset|empty|is_string|isArray|parse|stringify|loads|dumps|json|importKey|sign\w{0,12}|fetch|axios|got|post|request|atob|btoa|pack|unpack|\w{0,10}Array|TextEncoder|status|code|send|end|set|header|append|push|timingSafeEqual|compare_digest|Equal|ConstantTimeCompare|hash_equals|(?:fixed_length_)?secure_compare)$/;
/** A field that came with the request and has a key in its name: `req.get("x-job-key")`, `request.headers["X-Signature"]`, `req.query.token`, not `Deno.env.get("MAIL_KEY")`. */
const SENT_KEY = /(?<!\b(?:env|environ|\w{0,20}[cC]onfig\w{0,10}|conf|cfg|settings?|secrets?|vault|cache|redis|kv)\s{0,4}(?:\?\.|\.|->|::)\s{0,4})\b(?:get|Get|GetHeader|Values|header|headers|query|body|params|args|form|values|cookies)\s{0,4}(?:\?\.)?(?:[([]\s{0,4}["'`]|\.(?!\s{0,4}(?:get|header|headers|query|body|params)\b))\s{0,4}([\w-]{1,60})/g;
/** Looks for a row by what it is given. */
const LOOKS_UP = /^(?:find(?:Unique|First|One|Many|By|_by|_or|AndCount)\w{0,20}|where|exists\??|count|filter_by|eq|query|select|findOne)$/;
/**
 * Whether a handler may turn somebody away in a form that `holds` does not know: `KEYS.includes(req.get("x-key"))`,
 * `PARTNERS[key]`, `theirs.split(",").includes(ours)`, or an answer of 401 for whatever reason, but for one to somebody
 * who sent nothing (`if (!sig) return 401`). `gone`: what was seen to have no say; `loud`: whether the answer counts.
 */
function asksOtherwise(t, gone, loud = true) {
  const { code, bare, pair, out } = t;
  const known = (i) => gone.some(([a, z]) => i >= a && i < z);
  if (loud) for (const m of code.matchAll(new RegExp(TURNED_AWAY.source, "g"))) if (!known(m.index) && !questions(t).some((q) => m.index >= q.yes[0] && m.index < q.yes[1] && asksThere(t, q.cond)?.gone)) return true;
  // what was sent and has a key in it, and the digest that the app makes itself
  const made = namesFor(code, /hmac|HMAC|createHash|digest|\bMac\b/);
  const [sent, sealed] = [namesFor(code, SENT), namesFor(code, SEALED)];
  const names = new Set([...sealed].filter((n) => (sent.has(n) || made.has(n)) && !/idempot|csrf|xsrf/i.test(n)));
  const at = [...bare.matchAll(/(?<![\w$.])\$?[A-Za-z_][\w$]*/g)].filter((m) => names.has(m[0])).map((m) => [m.index, m.index + m[0].length]);
  for (const m of code.matchAll(SENT_KEY)) {
    const open = m.index + /^\w+\s*(?:\?\.)?/.exec(m[0])[0].length;
    if (SEALED.test(m[1]) && !/idempot|csrf|xsrf/i.test(m[1])) at.push([m.index, bare[open] === "." ? m.index + m[0].length : Math.max(open, pair[open]) + 1]);
  }
  if (at.length > 200) return true;
  for (const [i, end] of at) {
    if (known(i)) continue;
    // (Python's `key not in KEYS`)
    let asked = /^\s+(?:not\s+)?in\s+[\w$]/.test(bare.slice(end, end + 60)) && !/\bfor\s+$/.test(bare.slice(Math.max(0, i - 20), i)) ? i : -1;
    for (let k = out[i], deep = 0; asked < 0 && k >= 0 && deep < 12; k = out[k], deep++) {
      const before = bare.slice(Math.max(0, k - 80), k);
      const name = /([\w$]+)\s*$/.exec(before)?.[1];
      if (bare[k] === "{" ? !/(?:[(,:=[$]|\breturn)\s*$/.test(before) : bare[k] === "(" && WRITES_DOWN.test(before)) break;
      // (a function of the project that takes no notice of it: `verifySignature(body, sig) { return true; }`)
      const its = t.x && bare[k] === "(" ? t.near.get(/(?:[\w$]+(?:\?\.|\.|->|::)){0,2}[\w$]+[?!]?\s*$/.exec(before)?.[0].trim()) : null;
      // (whether the same signature came before: `db.delivery.findUnique({ where: { signature } })`)
      if (bare[k] === "(" && LOOKS_UP.test(name ?? "") && sigNames(t).has(bare.slice(i, end))) break;
      if (its?.is === "none" && ignores(t.x, its.fn, takenAs(t, k, i, its.fn))) continue;
      if (bare[k] === "[" ? /[\w$)\]]\s*$/.test(before) && !/\b(?:return|await|of|in|case|yield|and|or|not|print|puts)\s*$/.test(before) : bare[k] === "(" && name && !NO_QUESTION.test(name)) asked = k;
    }
    if (asked >= 0 && decides(t, asked, gone)) return true;
  }
  return false;
}

/** Whether something hangs on what the call or the look-up at `k` gives: not on `audit(key);`, nor where it is only written down. */
function decides(t, k, gone) {
  const { bare, pair, out } = t;
  const from = receiver(t, k);
  for (let o = out[from], deep = 0; o >= 0 && bare[o] !== "{" && deep < 8; o = out[o], deep++) if (bare[o] === "(" && WRITES_DOWN.test(bare.slice(Math.max(0, o - 160), o))) return false;
  const begin = beginsAt(t, from);
  if (begin < 0) return true;
  const head = bare.slice(begin, from);
  const end = /[([]/.test(bare[k]) && pair[k] > 0 ? pair[k] + 1 : k;
  if (/^\s*(?:(?:await|void)\s+)?$/.test(head)) return (/(?:verify|validate|check|assert|require|ensure|must|authenticate|authorize|guard|confirm|protect)/i.test(bare.slice(from, k)) && !swallowed(t, from)) || /^\s*(?:\|\||&&|\?(?!\.)|(?:or|and)\b)/.test(bare.slice(end, end + 80));
  const to = /^\s*(?:(?:const|let|var|final)\s+)?([\w$,\s]{1,120}?)(?:\s*:\s*[\w$<>[\]| .]{1,60})?\s*(?::=|=(?![=>~]))\s*(?:await\s+)?(?:new\s+)?$/.exec(head);
  return !to || !to[1].split(",").map((n) => n.trim()).every((n) => /^[\w$]+$/.test(n) && onlySaid(t, n, [...gone, [begin, end]], false));
}

// (what a way in does with a signature, through the functions that it calls)

const NO_CHECK = { is: "none", open: false };
/** What a function does itself when a check goes wrong, other than give something back: it throws, answers or goes on to the next. */
const STOPS_IT = /\b(?:throw|raise|abort\w{0,20}|halt|die|exit|reject|panic|assert\w{0,20}|redirect_to|createError)\b|\bnext\s{0,4}\(|\b(?:cb|callback|done)\s{0,4}\(|\b(?:res|response|reply)\s{0,4}\.\s{0,4}(?:status|sendStatus|send|end|json|writeHead|code)\b|\bhttp\.Error\b|\bAbort\w{0,20}\s{0,4}\(|\bWriteHeader\b|\bhttp_response_code\b|\brender\b|\bhead\s{1,4}:|\blog\s{0,4}\.\s{0,4}(?:Fatal|Panic)/;
/** Two things held against each other sign by sign: `bad |= a.charCodeAt(i) ^ b.charCodeAt(i)`. */
const BY_SIGN = /[^|]\|=|(?<![\\[])\^/;
/** Whether a text says anything of what is looked at here, before it is read closely. */
const MAY_HOLD = /ign|erif|alid|[hH]mac|HMAC|igest|ebhook|onstruct|qual|ompare|same|[=!]==?|[tT]oken|[kK]ey|[sS]ecret|[|^]=|\^|assert|expect|check/;

/** Pieces of a file (`segs`, the handler or one function) as the readers above take them, with what the functions they call are. */
function pieceOf(x, segs, deep) {
  const g = segs[0];
  const memo = (g.u.pieces ??= new Map());
  const key = segs.map((o) => `${o.u.file}:${o.from}:${o.to}`).join(" ");
  let t = memo.get(key);
  if (!t) {
    const [code, bare] = ["code", "bare"].map((k) => segs.map((o) => o.u[k].slice(o.from, o.to)).join("\n"));
    t = bracketsOf(code, bare);
    t.go = g.u.file.endsWith(".go");
    t.ruby = g.u.file.endsWith(".rb");
    if (t.ruby || g.u.file.endsWith(".py")) t.def ??= [];
    [t.x, t.u] = [x, g.u];
    memo.set(key, t);
    t.near = code.length > 60_000 || deep > 3 ? new Map() : new Map(segs.flatMap((o) => [...callsIn(x, o)]).map(([name, fn]) => [name, { ...kindOf(x, fn, deep + 1), fn }]));
  }
  return t;
}

/** The project's functions that a piece calls, by the words it calls them with: Map("lib.verify" -> fn). */
function callsIn(x, g) {
  const { u } = g;
  const out = new Map();
  const add = (name, fn) => {
    if (fn && fn.u && !(fn.u === u && fn.from <= g.from && fn.to >= g.to)) out.set(name, fn);
  };
  const text = u.bare.slice(g.from, g.to);
  if (/\.rb$/.test(u.file)) {
    // (`head :unauthorized unless signed?`: a method of the class is called by its name alone)
    const all = rubyMethods(u);
    for (const m of text.matchAll(/(?<![\w.:@])([a-z_]\w*[?!]?)/g)) if (all.has(m[1]) && out.size < 60) add(m[1], all.get(m[1]));
    return out;
  }
  for (const m of text.matchAll(/(?<![\w$.>:])([A-Za-z_$][\w$]*)(?:(\?\.|\.|->|::)([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?)?\s*(?:<[^<>()\n]{0,80}>)?\(/g)) {
    if (out.size >= 60) break;
    const [, a, by, b, c] = m;
    const name = `${a}${b ? by + b : ""}${c ? `.${c}` : ""}`;
    if (out.has(name) || (NOT_A_CALL.test(a) && !b)) continue;
    const self = /^(?:this|self|\$this)$/.test(a);
    if (!b) add(name, lookup(x, u, a) ?? (/\.go$/.test(u.file) ? x.go(a) : null));
    else if (c) add(name, self ? held(x, u, b, c) : null);
    else add(name, self ? methodOf(u, b) : (member(x, u, a, b) ?? (/\.go$/.test(u.file) ? x.go(b) : null)));
  }
  return out;
}
/** The methods of a Ruby file: Map(name -> { u, name, from, to }). */
function rubyMethods(u) {
  if (!u.defs) {
    u.defs = new Map();
    for (const m of u.bare.matchAll(/^([ \t]{0,40})(?:private\s{1,4}|protected\s{1,4})?def\s{1,9}(?:self\.)?([a-z_]\w{0,80}[?!]?)/gm)) {
      const end = u.bare.slice(m.index + m[0].length, m.index + 20_000).search(new RegExp(`\\n${m[1]}end\\b`));
      if (end >= 0 && !u.defs.has(m[2])) u.defs.set(m[2], { u, name: m[2], at: m.index, from: m.index + m[0].length, to: m.index + m[0].length + end, params: "", start: m.index });
    }
  }
  return u.defs;
}

/**
 * What a function of the project is to one who calls it, { is, open }: "stops" when it checks a signature or a key and
 * throws or answers by itself (or may), "gives" when it says yes or no and somebody has to listen, "idle" when it looks
 * and nothing hangs on it, "none" when it checks nothing. `open`: a request without a signature gets past it.
 */
function kindOf(x, fn, deep = 0) {
  const memo = (fn.u.kinds ??= new Map());
  const key = `${fn.from}:${fn.to}`;
  if (!memo.has(key)) {
    // (functions that call each other in a ring)
    memo.set(key, NO_CHECK);
    memo.set(key, /\.(?:java|kt)$/.test(fn.u.file) || !MAY_HOLD.test(fn.u.code.slice(fn.from, fn.to)) && deep > 2 ? NO_CHECK : kindIn(x, fn, deep));
  }
  return memo.get(key);
}
function kindIn(x, fn, deep) {
  const t = pieceOf(x, [fn], deep);
  if (t.code.length > 60_000) return { is: "stops", open: false };
  const { list, sure, odd } = checksIn(t);
  if (odd) return { is: "stops", open: false };
  const stops = (i) => {
    const gone = questions(t).filter((q) => asksThere(t, q.cond)?.gone).map((q) => q.yes);
    return [...t.bare.slice(i).matchAll(new RegExp(STOPS_IT.source, "g"))].some((m) => !gone.some(([a, z]) => i + m.index >= a && i + m.index < z));
  };
  const say = (is, at) => ({ is, open: letsUnsigned(t, at, is) || (is !== "none" && [...t.near.values()].some((k) => k.open) && !sure.length && at.length < 2) });
  // (`try { return constructEvent(...); } catch { return null; }`: whoever calls it has to look)
  if (sure.length) return say(sure.every(({ i }) => ((r) => r?.caught.length > 0 && !r.caught.some(([a, z]) => STOPS_IT.test(t.bare.slice(a, z))))(tryAround(t, i))) ? "gives" : t.go ? "gives" : "stops", sure.map((o) => o.i));
  if (unheeded(t.code, t.bare, true, t)) return { is: "idle", open: false };
  const live = list.filter((o) => !o.idle).map((o) => o.i);
  if (live.length) return say(live.some(stops) ? "stops" : "gives", live);
  if (asksOtherwise(t, [])) return { is: stops(0) ? "stops" : "gives", open: false };
  return BY_SIGN.test(t.code) && /\breturn\b/.test(t.bare) ? { is: "gives", open: false } : NO_CHECK;
}

/** Whether what a function gives back is what its check says: `return ours === theirs;`, `const ok = same(ours, theirs); return ok;`, not `req.verified = ours === theirs; return true;`. */
export function givesItsCheck(x, fn) {
  const t = pieceOf(x, [fn], 0);
  if (t.code.length > 60_000) return false;
  const { list, sure } = checksIn(t);
  return sure.length > 0 || list.some((o) => {
    if (o.idle) return false;
    let k = o.i;
    while (t.out[k] >= 0 && t.bare[t.out[k]] !== "{") k = t.out[k];
    const begin = beginsAt(t, k);
    const head = begin < 0 ? "" : t.bare.slice(begin, k);
    if (/^\s*(?:return|if|else|throw)\b|=>\s*$/.test(head)) return true;
    const to = /^\s*(?:(?:const|let|var)\s+)?([\w$]{1,60})\s*(?::[^=]{1,40})?=/.exec(head)?.[1];
    return !!to && new RegExp(`\\b(?:return|if)\\b[^;\\n]{0,200}(?<![\\w$.])${to.replace(/\$/g, "\\$&")}(?![\\w$])`).test(t.bare.slice(o.end));
  });
}

/** What is said of a signature that keeps nobody out. */
const UNSIGNED = "the signature is checked, but a request without one was not seen to be turned away";
const NOT_HEARD = "the signature is checked, and nobody is turned away when it is wrong";
/**
 * What becomes of the signature or the key that comes with a request, by what a way in does with it (`segs`: its own
 * text) and the project's functions that it calls: { signed, loose, why, alone, lib }. `signed`: it is checked, or may
 * be, and somebody is turned away for it (`lib`: by a library whose call says little of it); `loose`: it is compared or
 * checked, nobody listens, and that is certain; `why`: in words, where nobody is turned away (`alone`: its answers of
 * 401 are all about the signature). A header that is only read, or only asked to be there, is no check. `front`: it
 * stands in front of a way in, and where it does nothing the request goes on.
 */
export function signs(x, segs, front = false) {
  const t = pieceOf(x, segs, 0);
  if (t.code.length > 60_000) return { signed: false, loose: false, why: "the signature is read, and what is done with it was too long to be read" };
  const memo = (t.signs ??= new Map());
  if (memo.has(front)) return memo.get(front);
  const { list, sure, odd } = checksIn(t);
  const asSent = sentIn(t.code);
  const live = list.filter((o) => !o.idle && (!o.plain || asSent(o.left) || asSent(o.right) || /\bsig\b|signature|hmac|digest|verification_?status/i.test(o.left + o.right)));
  // (Ruby: `rescue BadSignature` of the method itself, which writes it down, and the request goes on)
  const caught = front && t.ruby && sure.length > 0 && !list.length ? /\n[ \t]*rescue\b([^]*)$/.exec(t.bare) : null;
  const lost = !!caught && sure.every((o) => o.i < caught.index) && !LEAVES.test(caught[1]) && !/^[ \t]*begin\b/m.test(t.bare);
  const loose = lost || (!sure.length && !odd && unheeded(t.code, t.bare, false, t));
  const at = [...live, ...sure].map((o) => o.i);
  const open = !loose && !odd && (letsUnsigned(t, at, front ? "front" : null) || (at.length === 1 && !wantsOne(t) && ([...t.near].some(([name, k]) => k.open && t.code.startsWith(name, at[0])) || helperSkips(t, at))));
  const signed = !loose && !open && (odd || at.length > 0 || asksOtherwise(t, list.flatMap((o) => (o.idle ? [o.idle] : [])), false));
  const why = open ? UNSIGNED : loose ? (lost || list.some((o) => o.by) ? NOT_HEARD : "what is sent is compared, and nobody is turned away for it") : signed || !SIG_NAME.test(t.code) ? null : ((to) => (to ? `the signature is handed to ${to}(), and what that does with it could not be read` : "the signature is read, and never checked"))(givenTo(t));
  // (whether it is only the signature that it turns away for: `if (sig.length !== ours.length) return res.status(401).end()`)
  const names = why ? sigNames(t) : null;
  const alone = !!why && [...t.code.matchAll(new RegExp(TURNED_AWAY.source, "g"))].slice(0, 40).every((m) => questions(t).some((q) => [q.yes, q.no].some((r) => r && m.index >= r[0] && m.index < r[1]) && (SIG_NAME.test(q.cond) || anyOf(names, q.cond.replace(/[$@]/g, "")))));
  return memo.set(front, { signed, loose, why, alone, lib: signed && [...list, ...sure].some((o) => o.lib) }).get(front);
}

/** The field of the request in which a function leaves what its check says, for somebody else to look at: `req.verified = ours === theirs;`. */
const LEFT_ON = /\b(?:req|request|ctx|context|res\s?\.\s?locals)(?:\s+as\s+[\w$]{1,40}\s?\))?\s?\.\s?([\w$]{1,60})\s?=(?!=)[^;\n]{0,300}?(?:[=!]==?|\w{0,40}(?:[eE]qual|[vV]erif|[vV]alid|[cC]ompare)\w{0,40}\s?\()/;
const leftOn = (fn) => LEFT_ON.exec(fn.u.bare.slice(fn.from, Math.min(fn.to, fn.from + 20_000)))?.[1] ?? null;
/**
 * What a handler does with such a field, before it does anything else: true where a request without it is turned away
 * (`if (!req.verified) return res.sendStatus(401);`), false where it is looked at in another way, null where it is not.
 */
export function heedsLeft(x, segs, name) {
  const t = pieceOf(x, segs, 0);
  const its = `\\b(?:req|request|ctx|context|locals)(?:\\s+as\\s+[\\w$]{1,40}\\s?\\))?\\s?\\.\\s?${name.replace(/\$/g, "\\$&")}(?![\\w$])`;
  if (!new RegExp(its).test(t.bare)) return null;
  const without = new RegExp(`^\\s*(?:!\\s?\\(?${its}|\\(?${its}\\s?(?:===?\\s?false|!==?\\s?true))\\s*$`);
  return questions(t).some((q) => ((p) => (p?.any ? p.parts : [q.cond]).some((c) => without.test(c)))(partsOf(q.cond)) && /\b(?:return|throw)\b/.test(t.bare.slice(...q.yes)) && !/\bawait\b|\.\s?(?:create|update|save|insert|delete|destroy)\b/.test(t.bare.slice(0, q.i)));
}

/** The same of what stands in front of a way in: a function, or the names of some (`verifyHook`, `express.json({ verify: verifyHook })`). `flag`: the field of the request its answer is left in. */
export function signsInFront(x, g) {
  // (`express.json({ verify: (req, res, buf) => { ... } })`: what that function gives back is thrown away)
  const { u } = g;
  const at = /\bverify["']?\s{0,4}:\s{0,4}(?=(?:async\s{0,4})?(?:function\b|\(|[\w$]{1,40}\s{0,4}=>))/.exec(u.bare.slice(g.from, g.to));
  const inner = at ? enclosing(u, g.from + at.index, "{") : -1;
  const arg = inner >= g.from ? argsIn(u, inner).find(([a, z]) => a <= g.from + at.index && z > g.from + at.index) : null;
  if (arg) {
    const { is, open } = kindOf(x, { ...segOf(u, g.from + at.index + at[0].length, arg[1]), name: "verify" });
    if (is === "gives" || is === "idle") return { signed: false, loose: true, why: NOT_HEARD, flag: leftOn(segOf(u, ...arg)) };
    if (is === "stops") return { signed: !open, loose: false, why: open ? UNSIGNED : null };
  }
  const own = signs(x, [g], true);
  if (own.signed || /=>|\bfunction\b/.test(g.u.bare.slice(g.from, g.to))) return own;
  const all = [own];
  for (const m of [...g.u.bare.slice(g.from, g.to).matchAll(/(?<![\w$.])([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?(?!\s*[\w$(:.])/g)].slice(0, 40)) {
    const fn = m[2] ? member(x, g.u, m[1], m[2]) : lookup(x, g.u, m[1]);
    if (!fn) continue;
    const { is, open } = kindOf(x, fn);
    // (what `verify` of a body parser gives back is thrown away: it has to throw)
    const lost = is === "gives" && /\bverify\s*:\s*$/.test(g.u.bare.slice(Math.max(g.from, g.from + m.index - 20), g.from + m.index));
    if (open) all.push({ signed: false, why: UNSIGNED });
    else if (is === "idle" || lost) all.push({ signed: false, why: NOT_HEARD, flag: leftOn(fn) });
    else if (is !== "none") all.push({ signed: true });
    else all.push(signs(x, [fn], true));
  }
  return all.find((v) => v.signed) ?? all.find((v) => v.why) ?? own;
}

/** Tells of one side of `===` whether it is a key, a token or a signature that came with the request, by what it says or by its name's own line. */
function sentIn(code) {
  const [sent, sealed] = [namesFor(code, SENT), namesFor(code, SEALED)];
  // (`FIRST_KEY` is the app's own)
  return (t) => (SENT.test(t) || anyOf(sent, t)) && (SEALED.test(t.replace(/\b[A-Z][A-Z\d_]+\b/g, "")) || anyOf(sealed, t) || /passw|passcode|\bcode\b|\bhash\b/i.test(t));
}

/** One field of what was sent, `req.body.signature`, `params.id`, and what the visitor or their browser holds: a session, a cookie, their own row. */
const THEIR_OWN = /\b(?:(?:req|request|ctx|context|event|c)\s*\??\.\s*)?(?:body|params|query|input|cookies?|session|user|me|account|viewer|searchParams|formData|data|args)\b(?:\s*\??\.\s*(?:get\s*\([^()]*\)|[\w$]+)|\s*\[[^\][]{1,60}\]){1,4}|\b(?:req|request|c\s*\.\s*req)\s*\.\s*(?:get|header|cookie)\s*\([^()]*\)|\b(?:cookies|headers)\s*\(\s*\)|\b(?:req|request)\s*\.\s*headers?\b(?:\s*\.\s*(?:get\s*\([^()]*\)|[\w$]+)|\s*\[[^\][]{1,60}\])/g;
/** What only gives a value another form on its way to be compared, and the names of options: `{ minStrokes: 3 }`. */
const FORMS = /["'`][^"'`\n]*["'`]|\.\s*[\w$]+|(?<![\w$?])[\w$]{1,40}\s*:(?!:)|\b(?:Buffer|String|TextEncoder|Uint8Array|new|await|crypto|from|typeof|undefined|null|true|false)\b/g;
/** One field that came in the address or beside the request, and is a signature by its name: `req.query.sig`, `req.get("x-signature")`. */
const SIG_FIELD = /(?:query|params|headers?|cookies?|searchParams)\s*(?:\?\.|\.|\[|\()[^,;\n]{0,40}(?:sig\b|signature|hmac|digest)|\.\s*(?:get|header)\s*\(\s*["'`][\w-]{0,40}(?:sig\b|signature|hmac|digest)/i;
/** What a function does that looks at a real signature: a digest or a public key is made use of. */
const CRYPTO = /[hH]mac|HMAC|createVerify|createPublicKey|PUBLIC_?KEY|publicKey|SECRET|[sS]ecret|\bsubtle\b|\bdigest\b|timingSafe|createHash|\bsign\w{0,12}\s*\(|\.verify\s*\(|\bed25519\b/;
/** The same of a function it calls, where a word like `secret` may be there for something else. */
const DIGESTS = /createHmac|createVerify|createHash|timingSafe|\bsubtle\b|[hH]mac|HMAC|\bed25519\b|\.verify\s*\(/;
/** Whether what a function calls makes the digest, two steps deep: `makeSignature(id) === sig`. One that is not here is taken by its name. */
const digests = (its, deep = 2) =>
  [...new Set([...its.text.matchAll(/(?<![\w$.])((?:[\w$]{1,40}\.){0,3}[\w$]{1,60})\s*\(/g)].slice(0, 40).map((m) => m[1]))].some((name) => {
    const inner = its.look(name);
    return inner ? DIGESTS.test(inner.text) || (deep > 1 && digests(inner, deep - 1)) : /^verif\w*$|(?:signature|hmac|digest)$/i.test(name.split(".").at(-1));
  });
/**
 * Whether a handler takes a message that somebody signed: `constructEvent(...)`, `verifySignature(req)`, a link with a
 * signature of its own (`verifySignature(req.params.id, req.query.sig)`), a digest that is compared and heeded. A token
 * of the visitor's own form (CSRF), a PIN, a name signed on a document (`validateSignature(req.body.signature)`) and a
 * comparison that nobody listens to are not that. `look`: the project's own function of a name, { text, look }, `look`
 * from its own file on, or null.
 */
export function signedBySender(code, bare, look = () => null) {
  if (/\b[cC]onstruct_?[eE]vent\w{0,10}\s*\(/.test(code)) return true;
  const pair = pairsOf(bare);
  const said = new Map();
  // what a text is about: "form" (a CSRF token), "own" (only what the visitor sent or holds), or "else"
  const about = (text) => {
    if (/csrf|xsrf/i.test(text)) return "form";
    const kinds = namesIn(text).map(given);
    return kinds.find((k) => k === "form") ?? kinds.find((k) => k === "else") ?? "own";
  };
  const namesIn = (text) => [...new Set([...text.replace(THEIR_OWN, " ").replace(FORMS, " ").matchAll(/(?<![\w$.])[A-Za-z_$][\w$]*/g)].map((m) => m[0]))];
  // the same of a name, by the line that sets it: `const theirs = Buffer.from(req.get("x-signature"))`, `const { signature } = req.body`
  const lines = new Map();
  const given = (name) => {
    if (!said.has(name)) {
      said.set(name, "else");
      const n = name.replace(/\$/g, "\\$&");
      const line = said.size > 40 ? null : new RegExp(`\\b(?:const|let|var)\\s+(?:${n}(?![\\w$])\\s*(?::[^=\\n]{1,60})?|(\\{)[^{}=]{0,200}(?<![\\w$])${n}(?![\\w$])[^{}=]{0,200}\\}\\s*)=(?![=>])\\s*([^;\\n]{1,400})`).exec(code);
      if (line) lines.set(name, !line[1] ? line[2] : /\.\s*(?:json|formData)\s*\(\s*\)\s*$/.test(line[2]) ? `body.${name}` : `${line[2].trim()}.${name}`);
      if (line) said.set(name, about(lines.get(name)));
    }
    return said.get(name);
  };
  // (`req.params.id`, or a name that holds it)
  const sent = (text) => text.search(THEIR_OWN) >= 0 || namesIn(text).some((n) => given(n) === "own" && lines.get(n)?.search(THEIR_OWN) >= 0);
  for (const m of code.matchAll(/((?:[\w$]{1,40}\.){0,3})\b(timingSafeEqual|(?:verify|validate|check)\w{0,20}(?:Signature|Hmac|HMAC|Webhook)\w{0,10})\s*\(/g)) {
    const open = m.index + m[0].length - 1;
    const text = pair[open] > 0 ? code.slice(open + 1, Math.min(pair[open], open + 600)) : "";
    if (!text.trim()) continue;
    const kind = about(text);
    if (kind === "form") continue;
    let signed = kind === "else";
    if (m[2] !== "timingSafeEqual" && !signed) {
      const its = look(m[1] + m[2]);
      // the message and its signature, two things that were sent, or one field that can be nothing else
      // (`verifySignature({ id, signature })`: its fields)
      const args = argsIn({ bare, pair }, open).flatMap(([a, z]) => {
        const at = a + bare.slice(a, z).search(/\S/);
        return bare[at] === "{" ? argsIn({ bare, pair }, at).map((f) => code.slice(...f).replace(/^\s*[\w$]{1,60}\s*:/, "")) : [code.slice(a, z)];
      }).filter(sent);
      signed = its ? CRYPTO.test(its.text) || digests(its) : args.length > 1 || (args.length === 1 && SIG_FIELD.test(lines.get(args[0].trim()) ?? args[0]));
    }
    if (signed) return !unheeded(code, bare);
  }
  return false;
}

/** Whether a way in reads a signature that came with the request, or a method of its own class that it calls does, in PHP and Ruby. */
export const speaksOfSign = (x, segs) => segs.some((g) => [g, ...(/\.(?:rb|php)$/.test(g.u.file) ? callsIn(x, g).values() : [])].some((f) => ((text) => SIGNATURE.test(text) || SIG_NAME.test(text))(f.u.code.slice(f.from, Math.min(f.to, f.from + 60_000)))));
/**
 * What a guard of PHP or Ruby says (`v`), which is judged by its words, put with what it does with a signature. One that
 * asks for a signature and lets a request without one through asks nobody. Nothing changes where it asks for a person.
 */
export function withSign(x, v, fn, person) {
  const text = fn.u.code.slice(fn.from, fn.to);
  if (person.test(text) || !speaksOfSign(x, [fn])) return v;
  const is = signs(x, [fn], true);
  if (is.signed) return v.as === "asks" ? { ...v, sign: true } : v;
  return is.why && v.as !== "unread" && !v.why ? { ...v, as: "lets", past: true, why: is.why } : v;
}

/** Puts down what a thing in front does with a signature: `signature` when it is checked, `unsigned` why nobody is turned away. */
export function saysSigned(out, v) {
  if (v.signed) out.signature = true;
  else if (v.why) [out.unsigned, out.flag] = [out.unsigned ?? v.why, out.flag ?? v.flag];
}
/**
 * The same for a key of the app's own: `secret` when it is held against what was sent and somebody is turned away. `s`:
 * what `shown` says of it; `how`: what it does with a stranger, where it was followed. One that lets him on keeps nobody
 * out, whatever it checks: only why is said.
 */
export function saysKept(x, out, s, segs, how = null) {
  if (!s.signature && !(s.secret && s.refuses)) return;
  const v = signs(x, segs, true);
  if (/^(?:lets|nothing)$/.test(how)) {
    if (v.why || (v.signed && how === "nothing")) out.unsigned ??= v.why ?? NOT_HEARD;
    return;
  }
  if (s.signature || v.loose) saysSigned(out, v);
  if (s.secret && s.refuses && !v.loose && !v.why) out.secret = true;
}

/** Puts down why one thing in front lets a request through, or that it could not be read, with its name: another one may have said the first. */
export function noted(out, v, name) {
  if (v.as === "unread" && typeof out.unread !== "string") [out.unread, out.unreadOf] = [v.what ?? "", name];
  if (v.why && !out.why) [out.why, out.whyOf] = [v.why, name];
}

/**
 * What stands in front in Python and Go is followed as a stranger's request (`pyGuard`, `goGuard`, `pyNeeds`); what
 * cannot be followed, and PHP's and Ruby's names, are read by their words. The answer goes into `out`: `who` when it
 * asks everybody, `some` when it lets this request through, `unread` when that could not be read. Of two things in
 * front each has its own reason: `unreadOf` and `whyOf` say whose it is.
 */
export function inFront(x, g, text, out, d) {
  let past = true;
  const told = (v, name) => {
    past &&= v.past ?? false;
    if (v.as === "asks") out.who ??= name;
    else if (v.as === "lets" || v.as === "unread") {
      out.some ??= name;
      noted(out, v, name);
    }
  };
  if (g.role) {
    const fn = g.fn;
    const s = shown(x, [fn], 1);
    out.limit ||= s.limit;
    out.captcha ||= s.captcha;
    const v = remembered(x, `${fn.u.file}:${fn.from}:${g.from}:${g.role}`, d, () => pyGuard(x, g, d));
    if (v) {
      told(v, fn.name);
      saysKept(x, out, s, [fn], v.as);
      if (past) out.past.push(g);
      return;
    }
    if (turnsAway(s, fn.u.code.slice(fn.from, fn.to))) out.who ??= fn.name;
    saysKept(x, out, s, [fn]);
    return;
  }
  if (/\.py$/.test(g.u.file) && /\b(?:Depends|Security)\b/.test(text)) {
    const all = remembered(x, `${g.u.file}:${g.from}:${g.to}:needs`, d, () => pyNeeds(x, g.u, g.from, g.to, d));
    if (all) {
      const s = shown(x, [g], 2);
      out.limit ||= s.limit;
      out.captcha ||= s.captcha;
      for (const v of all) {
        told(v, v.name);
        if (v.fn) saysKept(x, out, shown(x, [v.fn], 1), [v.fn], v.as);
      }
      if (past) out.past.push(g);
      saysKept(x, out, s, [g]);
      return;
    }
  }
  const inline = /=>|\bfunction\b/.test(text);
  if (inline || /\b(?:Depends|Security|permission_classes|dependencies)\b/.test(text)) {
    const s = shown(x, [g], 2);
    out.limit ||= s.limit;
    out.captcha ||= s.captcha;
    out.who ??= turnsAway(s, text);
    saysKept(x, out, s, [g]);
    return;
  }
  let followedOnes = 0;
  for (const m of g.u.bare.slice(g.from, g.to).matchAll(/(?<![\w$])([A-Za-z_$][\w$]*)(?:\.([A-Za-z_$][\w$]*))?/g)) {
    const name = m[2] ?? m[1];
    const fn = (m[2] ? member(x, g.u, m[1], m[2]) : lookup(x, g.u, m[1])) ?? (/\.go$/.test(g.u.file) ? x.go(name) : null);
    if (LIMIT.test(name)) out.limit = true;
    if (fn) {
      const s = shown(x, [fn], 1);
      out.limit ||= s.limit;
      out.captcha ||= s.captcha;
      const v = /\.go$/.test(fn.u.file) ? remembered(x, `${fn.u.file}:${fn.from}`, d, () => goGuard(x, fn, d)) : null;
      if (v) {
        told(v, name);
        followedOnes++;
      } else if (!/csrf|cors|origin/i.test(name) && turnsAway(s, fn.u.code.slice(fn.from, fn.to))) out.who ??= name;
      saysKept(x, out, s, [fn], v?.as);
    } else if (GUARD.test(name) && !ONLY_NOTES.test(name) && !NO_GUARD.test(name)) out.who ??= name;
  }
  if (followedOnes && past) out.past.push(g);
  // ->middleware('auth'), ["auth:sanctum"], { "auth": true }
  const words = [...text.matchAll(/["']([\w:.-]{2,40})["']/g)].map((m) => m[1]);
  const word = words.find((w) => /^(?:auth|admin|can|role|permission|verified|jwt|sanctum|signed)\b/i.test(w));
  if (word) out.who ??= word;
  if (words.some((w) => /^throttle/i.test(w))) out.limit = true;
}

export const segOf = (u, from, to, extra = {}) => ({ u, at: from, from, to, params: "", ...extra });

/** The bracket of this kind that is open around `i`, or -1. */
export function enclosing(u, i, kind) {
  if (!u.out) {
    // the bracket each place is in, read once: a file may have ten thousand routes
    u.out = new Int32Array(u.bare.length + 1);
    for (let k = 0, now = -1; k < u.out.length; k++) {
      u.out[k] = now;
      const ch = u.bare[k];
      if (ch === "(" || ch === "[" || ch === "{") now = k;
      else if ((ch === ")" || ch === "]" || ch === "}") && u.pair[k] >= 0) now = u.out[u.pair[k]];
    }
  }
  let k = u.out[Math.max(0, Math.min(i, u.bare.length))];
  while (k >= 0 && u.bare[k] !== kind) k = kind === "{" ? u.out[k] : -1;
  return k;
}

export const joined = (a, b) => `/${`${a}/${b}`.split("/").filter(Boolean).join("/")}`;

/** Whether a middleware's own path covers a route's: "/api/*", "/api", "*". */
export const covers = (pattern, path) => {
  if (pattern === null || pattern === "" || pattern === "*" || pattern === "/*" || pattern === "/") return true;
  const base = pattern.replace(/\/?(?:\*|:\w+\*|\(\.\*\)).*$/, "").replace(/\/$/, "");
  const want = base.split("/");
  const have = path.split("/");
  return want.every((s, i) => s === have[i] || s.startsWith(":"));
};

export const LETS = /public|open|anon|guest|skip|bypass|static|asset|allow|login|signin|sign_in|exempt|ignore|exclu|free|passthrough|without|marketing/i;

/** One of Next's matcher patterns, as a test of a path; null when it is none, or could run for ever. */
export function matcherRe(p) {
  let out = "";
  for (let i = 0; i < p.length; i++) {
    if (p[i] === "(") {
      let d = 0;
      let k = i;
      for (; k < p.length; k++) {
        if (p[k] === "\\") k++;
        else if (p[k] === "(") d++;
        else if (p[k] === ")" && --d === 0) break;
      }
      out += p.slice(i, k + 1);
      i = k;
      continue;
    }
    const v = /^(\/?):(\w+)([*+?]?)/.exec(p.slice(i));
    if (v) {
      out += v[3] === "*" ? `(?:${v[1]}.*)?` : v[3] === "+" ? `${v[1]}.+` : v[3] === "?" ? `(?:${v[1]}[^/]+)?` : `${v[1]}[^/]+`;
      i += v[0].length - 1;
      continue;
    }
    out += p[i].replace(/[.*+?^${}|[\]\\]/g, "\\$&");
  }
  return plainRe(`^${out}/?$`);
}

/** A long text for people (a prompt, a message) says "session" and "author" without checking anything; SQL is read. */
const noProse = (t) => t.replace(/(["'`])(?:(?!\1)[^\\\n]|\\.){60,4000}\1/g, (q) => (/\b(?:SELECT|INSERT|UPDATE|DELETE|WHERE|FROM)\b/.test(q) ? q : '""'));

/** A database's own session is not a person's: `db.session.commit()`, `db: Session = Depends(get_db)`. */
export const noKeys = (t) => noProse(t).replace(/\bsession\s*:\s*(?:Async)?Session(?:Dep)?\b(?:\s*=\s*Depends\(\w+\))?|\b(?:db|database|sa)\.session\b|\b(?:Async)?Session\s*=\s*(?:Depends\(\w+\)|SessionLocal\w*\(?\)?)|:\s*(?:Async)?Session\b|\bsession\.(?:add|commit|execute|query|delete|refresh|flush|scalars?|rollback|close|exec|get\(\s*[A-Z])|\bget_(?:async_)?session\b|\bSessionLocal\b|\bSessionDep\b|\bstartSession\b/g, "").replace(/\b(?:process\.env|env|Deno\.env\.get\(|c\.env)[.\w("']*/g, "").replace(/\bapi_?[kK]ey\s*:/g, "").replace(/[Aa]uthorization["']?\s*[:,]\s*[`"'][^\n]*/g, "").replace(/import[^\n]*|https?:\/\/[^\s"'`]*/g, "");
