// `genclass cyber`: which sign-in stands in front of the ways into an app in Java or Kotlin (src/cyber/doors-jvm.mjs).
// Every protected app has an open twin: a sign-in is claimed only where the framework really asks for one.
import { describe, expect, it } from "vitest";
import * as doors from "../src/cyber/doors.mjs";
import { JVM_WAYS, jvmDoors } from "../src/cyber/doors-jvm.mjs";
import { mask } from "../src/cyber/read.mjs";
import { isolate } from "./helpers.js";
import { repoOf } from "./cyber-repo.js";

isolate();

type Files = Record<string, string>;
const J = "src/main/java/shop/";
const K = "src/main/kotlin/shop/";
const pom = (...names: string[]) => `<project><groupId>shop</groupId><artifactId>shop</artifactId><dependencies>${["spring-boot-starter-web", ...names].map((n) => `<dependency><artifactId>${n}</artifactId></dependency>`).join("")}</dependencies></project>`;
const SECURED = { "pom.xml": pom("spring-boot-starter-security") };
const PLAIN = { "pom.xml": pom() };
const APP = { [`${J}App.java`]: "@SpringBootApplication\npublic class App {\n  public static void main(String[] a) { SpringApplication.run(App.class, a); }\n}\n" };
const ORDERS = `@RestController
@RequestMapping("/api/orders")
public class OrderController {
  private final OrderRepository repository;
  @GetMapping
  public List<Order> all() { return repository.findAll(); }
  @DeleteMapping("/{id}")
  public void drop(@PathVariable Long id) { repository.deleteById(id); }
}
`;
const says = (list: { method: string | null; way: string; auth: string }[]) => Object.fromEntries(list.map((d) => [`${d.method ?? "ANY"} ${d.way}`, d.auth]));
/** What stands in front of each way in: { "GET /api/orders": "gate" }. */
const seen = (files: Files) => says(doors.doors(repoOf(files)).doors);
const why = (files: Files) => doors.doors(repoOf(files)).doors[0].by;
const both = (get: string, drop = get) => ({ "GET /api/orders": get, "DELETE /api/orders/:id": drop });
const GATE = both("gate");
const NONE = both("none seen");
/** The ways in as jvmDoors hands them to doors.mjs, with what was seen in front of each. */
const handed = (files: Files) => {
  const pairs = (bare: string) => {
    const to = new Int32Array(bare.length).fill(-1);
    const open: number[] = [];
    for (let i = 0; i < bare.length; i++) if ("([{".includes(bare[i])) open.push(i);
    else if (")]}".includes(bare[i]) && open.length) (to[i] = open.pop()!), (to[to[i]] = i);
    return to;
  };
  const units = Object.entries(files).filter(([f]) => /\.java$/.test(f)).map(([file, text]) => ({ file, js: false, text, ...mask(text), pair: null as unknown })).map((u) => ({ ...u, pair: pairs((u as unknown as { bare: string }).bare) }));
  const builds = Object.entries(files).filter(([f]) => !/\.java$/.test(f)).map(([file, text]) => ({ file, text }));
  return jvmDoors(units, builds).doors as { method: string; way: string; gate: unknown; unread: string | null; front: Record<string, unknown> | null }[];
};
/** An app with Spring Security, orders, and one chain with this body. */
const chain = (body: string, more = "", files: Files = {}, above = "") => ({ ...SECURED, ...APP, [`${J}OrderController.java`]: ORDERS, [`${J}Security.java`]: `@Configuration\n${above}\npublic class Security {\n  ${more}\n  @Bean SecurityFilterChain chain(HttpSecurity http) throws Exception {\n    ${body}\n    return http.build();\n  }\n}\n`, ...files });
const rules = (list: string, more = "", files: Files = {}) => chain(`http.authorizeHttpRequests(a -> a${list});`, more, files);
const REST = ".anyRequest().authenticated()";
const kotlin = (body: string, files: Files = {}) => ({ "build.gradle.kts": 'dependencies {\n  implementation("org.springframework.boot:spring-boot-starter-security")\n}\n', [`${J}OrderController.java`]: ORDERS, [`${K}Security.kt`]: `@Configuration\nclass Security {\n  ${body}\n}\n`, ...files });

describe("genclass cyber doors, Java and Kotlin: the rules of a chain", () => {
  it("a matcher inside csrf(...) or requiresChannel(...) does not say which addresses the chain is for", () => {
    const csrf = 'http.csrf(c -> c.ignoringRequestMatchers(antMatcher("/h2-console/**")));';
    expect(seen(chain(`${csrf} http.authorizeHttpRequests(a -> a${REST});`))).toEqual(GATE);
    expect(seen(chain(`http.requiresChannel(c -> c.requestMatchers("/admin/**").requiresSecure()).authorizeHttpRequests(a -> a${REST});`))).toEqual(GATE);
    expect(seen(chain(`${csrf} http.authorizeHttpRequests(a -> a.anyRequest().permitAll());`))).toEqual(NONE);
    expect(seen(chain(`http.securityMatcher(antMatcher("/admin/**")).authorizeHttpRequests(a -> a${REST});`))).toEqual(NONE);
  });
  it("an ordinary open rule for other addresses leaves the rest protected, and one for this address opens it", () => {
    const paths = { [`${J}Paths.java`]: 'public final class Paths {\n  public static final String BASE = "/auth";\n  public static final String[] OPEN = { BASE + "/login", "/docs/**" };\n}\n' };
    for (const other of ["PathRequest.toStaticResources().atCommonLocations()", "toStaticResources().atCommonLocations()", "PathRequest.toH2Console()", 'EndpointRequest.to("health")', "CorsUtils::isPreFlightRequest", 'new AntPathRequestMatcher("/login", "GET")', 'antMatcher(HttpMethod.GET, "/login")', 'mvc.pattern("/login")', "Paths.OPEN", 'POST, "/login"', 'PathPatternRequestMatcher.withDefaults().matcher("/login")']) expect(seen(rules(`.requestMatchers(${other}).permitAll()${REST}`, "", paths)), other).toEqual(GATE);
    for (const own of ['GET, "/api/orders"', 'new AntPathRequestMatcher("/api/**", "GET")', 'antMatcher(HttpMethod.GET, "/api/**")', 'mvc.pattern(HttpMethod.GET, "/api/orders")']) expect(seen(rules(`.requestMatchers(${own}).permitAll()${REST}`)), own).toEqual(both("none seen", "gate"));
  });
  it("lists of open addresses: put together, added to, looped over or kept in an enum", () => {
    const of = (extra: string) => [
      chain(`List<String> open = new ArrayList<>(List.of("/health"));\n    open.add("${extra}");\n    http.authorizeHttpRequests(a -> a.requestMatchers(open.toArray(new String[0])).permitAll()${REST});`),
      chain(`http.authorizeHttpRequests(a -> {\n      for (String path : OPEN) {\n        a.requestMatchers(path).permitAll();\n      }\n      a${REST};\n    });`, `static final String[] OPEN = { "/health", "${extra}" };`),
      chain(`http.authorizeHttpRequests(a -> {\n      OPEN.forEach(p -> a.requestMatchers(p).permitAll());\n      a${REST};\n    });`, `static final List<String> OPEN = List.of("/health", "${extra}");`),
      rules(`.requestMatchers(Stream.of(DOCS, OPEN).flatMap(Arrays::stream).toArray(String[]::new)).permitAll()${REST}`, `static final String[] DOCS = { "/docs/**" };\n  static final String[] OPEN = { "${extra}" };`),
      rules(`.requestMatchers(Arrays.stream(Open.values()).map(Open::getPath).toArray(String[]::new)).permitAll()${REST}`, "", { [`${J}Open.java`]: `public enum Open {\n  HEALTH("/health"), OTHER("${extra}");\n  private final String path;\n  Open(String path) { this.path = path; }\n  public String getPath() { return path; }\n}\n` }),
    ];
    for (const files of of("/login")) expect(seen(files)).toEqual(GATE);
    for (const files of of("/api/orders/**")) expect(seen(files)).toEqual(NONE);
  });
  it("rules in a method, a class or a field of their own are followed", () => {
    const list = (last: string) => `.requestMatchers("/login").permitAll().anyRequest().${last}()`;
    const forms = (last: string) => [
      chain("http.authorizeHttpRequests(this::ask);", `private void ask(AuthorizeHttpRequestsConfigurer<HttpSecurity>.AuthorizationManagerRequestMatcherRegistry r) { r${list(last)}; }`),
      chain("ask(http);", `private void ask(HttpSecurity http) throws Exception { http.authorizeHttpRequests(a -> a${list(last)}); }`),
      chain("http.authorizeHttpRequests(ask);", `private final Customizer<AuthorizeHttpRequestsConfigurer<HttpSecurity>.AuthorizationManagerRequestMatcherRegistry> ask = r -> r${list(last)};`),
      chain("http.authorizeHttpRequests(Rules.ask());", "", { [`${J}Rules.java`]: `final class Rules {\n  static Customizer<AuthorizeHttpRequestsConfigurer<HttpSecurity>.AuthorizationManagerRequestMatcherRegistry> ask() {\n    return r -> r${list(last)};\n  }\n}\n` }),
    ];
    for (const files of forms("authenticated")) expect(seen(files)).toEqual(GATE);
    for (const files of forms("permitAll")) expect(seen(files)).toEqual(NONE);
    // rules handed in from somewhere nobody can see
    const handed = { ...SECURED, [`${J}OrderController.java`]: ORDERS, [`${J}Security.java`]: "@Configuration\nclass Security {\n  @Bean SecurityFilterChain chain(HttpSecurity http, Customizer<Registry> ask) { return http.authorizeHttpRequests(ask).build(); }\n}\n" };
    expect(seen(handed)).toEqual(NONE);
    expect(why(handed)).toContain("Security.java");
  });
  it("what no rule names is shut under authorizeHttpRequests and open under authorizeRequests", () => {
    expect(seen(chain('http.authorizeHttpRequests(a -> a.requestMatchers("/admin/**").hasRole("ADMIN"));'))).toEqual(GATE);
    expect(seen(chain('http.authorizeRequests().antMatchers("/admin/**").hasRole("ADMIN").and().formLogin();'))).toEqual(NONE);
  });
  it("a switch in the configuration: a sign-in is claimed only when every branch asks", () => {
    const on = (other: string) => chain(`if (props.isEnabled()) {\n      http.authorizeHttpRequests(a -> a${REST});\n    } else {\n      http.authorizeHttpRequests(a -> a.anyRequest().${other}());\n    }`);
    expect(seen(on("permitAll"))).toEqual(NONE);
    expect(why(on("permitAll"))).toBe(`${J}Security.java asks for a sign-in or not by a condition: props.isEnabled()`);
    expect(seen(on("denyAll"))).toEqual(GATE);
    expect(seen(chain(`http.authorizeHttpRequests(a -> {\n      if (docs) { a.requestMatchers("/docs/**").permitAll(); }\n      a${REST};\n    });`))).toEqual(GATE);
    expect(seen(chain(`if (off) { return http.authorizeHttpRequests(a -> a.anyRequest().permitAll()).build(); }\n    http.authorizeHttpRequests(a -> a${REST});`))).toEqual(NONE);
  });
  it("two chains are asked in their order, and a profile of the developers opens nothing", () => {
    const two = (first: string, second: string, profile = ["", ""]) => ({ ...SECURED, [`${J}OrderController.java`]: ORDERS, [`${J}Security.java`]: `@Configuration\nclass Security {\n  @Bean @Order(2) ${profile[1]} SecurityFilterChain b(HttpSecurity http) { return http.authorizeHttpRequests(a -> a.anyRequest().${second}()).build(); }\n  @Bean @Order(1) ${profile[0]} SecurityFilterChain a(HttpSecurity http) { return http${profile[0] ? "" : '.securityMatchers(m -> m.requestMatchers("/api/**"))'}.authorizeHttpRequests(a -> a.anyRequest().${first}()).build(); }\n}\n` });
    expect(seen(two("authenticated", "permitAll"))).toEqual(GATE);
    expect(seen(two("permitAll", "authenticated"))).toEqual(NONE);
    expect(seen(two("permitAll", "authenticated", ['@Profile("dev")', '@Profile("!dev")']))).toEqual(GATE);
    expect(seen(two("permitAll", "authenticated", ['@Profile("demo")', '@Profile("!demo")']))).toEqual(NONE);
  });
  it("older apps: a class that is the chain, what it builds on, and what it ignores", () => {
    const old = (body: string) => ({ ...SECURED, [`${J}OrderController.java`]: ORDERS, [`${J}Security.java`]: `@Configuration\npublic class Security extends WebSecurityConfigurerAdapter {\n  @Override protected void configure(AuthenticationManagerBuilder auth) { auth.inMemoryAuthentication(); }\n  ${body}\n}\n` });
    expect(seen(old(""))).toEqual(GATE);
    expect(seen(old("@Override protected void configure(HttpSecurity http) throws Exception { super.configure(http); http.httpBasic(); }"))).toEqual(GATE);
    expect(seen(old('@Override public void configure(WebSecurity web) { web.ignoring().antMatchers("/css/**").antMatchers("/api/**"); }'))).toEqual(NONE);
    expect(seen(old('@Override protected void configure(HttpSecurity http) throws Exception {\n    var registry = http.authorizeRequests();\n    registry.antMatchers("/admin/**").hasRole("ADMIN");\n    registry.anyRequest().permitAll();\n  }'))).toEqual(NONE);
  });
  it("Kotlin: a body on the line below the sign, the short form, and constants of an object", () => {
    const chainOf = (list: string) => `@Bean\n  fun chain(http: HttpSecurity): SecurityFilterChain =\n    http.authorizeHttpRequests { ${list} }\n      .build()`;
    expect(seen(kotlin(chainOf("it.anyRequest().authenticated()")))).toEqual(GATE);
    expect(seen(kotlin(chainOf("it.anyRequest().permitAll()")))).toEqual(NONE);
    const dsl = (first: string) => kotlin(`@Bean\n  fun chain(http: HttpSecurity): SecurityFilterChain {\n    http {\n      authorizeHttpRequests {\n        ${first}\n        authorize(anyRequest, authenticated)\n      }\n    }\n    return http.build()\n  }`, { [`${K}Routes.kt`]: 'object Routes {\n  const val API = "/api"\n  val OPEN = listOf("$API/health", "/login")\n}\n' });
    expect(seen(dsl("Routes.OPEN.forEach { authorize(it, permitAll) }"))).toEqual(GATE);
    expect(seen(dsl('authorize(HttpMethod.GET, "${Routes.API}/orders", permitAll)'))).toEqual(both("none seen", "gate"));
    // what a method does is read there too
    const does = doors.doors(repoOf({ [`${K}Notes.kt`]: '@RestController\nclass Notes(private val notes: NoteRepository) {\n  @DeleteMapping("/notes/{id}")\n  fun drop(@PathVariable id: Long) =\n    notes.deleteById(id)\n}\n' })).doors[0].does;
    expect(does).toEqual(["deletes"]);
  });
});

describe("genclass cyber doors, Java and Kotlin: addresses", () => {
  it("an address made of constants is put together before the rules are asked", () => {
    const at = (path: string) => rules(`.requestMatchers("/api/public/**").permitAll()${REST}`, "", { [`${J}OrderController.java`]: ORDERS.replace('"/api/orders"', path), [`${J}ApiPaths.java`]: 'public interface ApiPaths {\n  String API = "/api";\n  String PUBLIC = API + "/public";\n}\n' });
    expect(seen(at('ApiPaths.PUBLIC + "/orders"'))).toEqual({ "GET /api/public/orders": "none seen", "DELETE /api/public/orders/:id": "none seen" });
    expect(seen(at('ApiPaths.API + "/orders"'))).toEqual(GATE);
    // a part nobody can read: the rules may let it in, and that is said
    const dark = at('Elsewhere.BASE + "/orders"');
    expect(Object.values(seen(dark))).toEqual(["none seen", "none seen"]);
    expect(why(dark)).toMatch(/could not be read/);
    // nothing opens any address: whatever it is, it is shut
    expect(Object.values(seen({ ...dark, ...rules(REST), [`${J}OrderController.java`]: ORDERS.replace('"/api/orders"', 'Elsewhere.BASE + "/orders"') }))).toEqual(["gate", "gate"]);
  });
  it("addresses that stand on an interface or a base class belong to the class that fills them in", () => {
    const api = { [`${J}OrdersApi.java`]: '@RequestMapping("/api/orders")\npublic interface OrdersApi {\n  @GetMapping\n  List<Order> all();\n  @DeleteMapping("/{id}")\n  void drop(@PathVariable Long id);\n}\n', [`${J}OrderController.java`]: "@RestController\npublic class OrderController implements OrdersApi {\n  public List<Order> all() { return repository.findAll(); }\n  public void drop(Long id) { repository.deleteById(id); }\n}\n" };
    const files = rules(`.requestMatchers(HttpMethod.GET, "/api/orders").permitAll()${REST}`, "", api);
    expect(seen(files)).toEqual(both("none seen", "gate"));
    expect(Object.fromEntries(doors.doors(repoOf(files)).doors.map((d: { method: string; does: string[] }) => [d.method, d.does]))).toEqual({ GET: ["reads"], DELETE: ["deletes"] });
    // an interface that calls another app is no way into this one
    expect(seen({ [`${J}Stock.java`]: '@FeignClient(name = "stock")\n@RequestMapping("/stock")\npublic interface Stock {\n  @GetMapping("/{id}")\n  Item one(@PathVariable Long id);\n}\n', [`${J}OrderController.java`]: ORDERS })).toEqual(NONE);
  });
  it("a prefix the configuration puts before every controller counts", () => {
    const files = rules('.requestMatchers("/api/**").authenticated().anyRequest().permitAll()', "", { [`${J}OrderController.java`]: ORDERS.replace("/api/orders", "/orders") });
    expect(Object.values(seen(files))).toEqual(["none seen", "none seen"]);
    expect(seen({ ...files, [`${J}Web.java`]: '@Configuration\npublic class Web implements WebMvcConfigurer {\n  public void configurePathMatch(PathMatchConfigurer c) { c.addPathPrefix("/api", HandlerTypePredicate.forAnnotation(RestController.class)); }\n}\n' })).toEqual(GATE);
  });
});

describe("genclass cyber doors, Java and Kotlin: annotations", () => {
  const with_ = (annotation: string, on: string, files: Files = {}) => chain("http.authorizeHttpRequests(a -> a.anyRequest().permitAll());", "", { [`${J}OrderController.java`]: ORDERS.replace("@DeleteMapping", `${annotation}\n  @DeleteMapping`), ...files }, on);
  it("each kind of annotation asks only where it is switched on", () => {
    const on: [string, string, boolean][] = [
      ["@PreAuthorize(\"hasRole('ADMIN')\")", "@EnableMethodSecurity", true],
      ["@PreAuthorize(\"hasRole('ADMIN')\")", "", false],
      ["@PreAuthorize(\"hasRole('ADMIN')\")", "@EnableGlobalMethodSecurity(securedEnabled = true)", false],
      ["@PreAuthorize(\"hasRole('ADMIN')\")", "@EnableMethodSecurity(prePostEnabled = false)", false],
      ['@Secured("ROLE_ADMIN")', "@EnableMethodSecurity", false],
      ['@Secured("ROLE_ADMIN")', "@EnableMethodSecurity(securedEnabled = true)", true],
      ['@Secured("IS_AUTHENTICATED_ANONYMOUSLY")', "@EnableMethodSecurity(securedEnabled = true)", false],
      ['@RolesAllowed("ADMIN")', "@EnableMethodSecurity", false],
      ['@RolesAllowed("ADMIN")', "@EnableGlobalMethodSecurity(jsr250Enabled = true)", true],
    ];
    for (const [annotation, how, asks] of on) expect(seen(with_(annotation, how)), `${annotation} ${how}`).toEqual(both("none seen", asks ? "checked" : "none seen"));
    expect(doors.doors(repoOf(with_('@Secured("ROLE_ADMIN")', "@EnableMethodSecurity"))).doors.find((d: { method: string }) => d.method === "DELETE").by).toBe("@Secured is written there, and nothing that switches it on was seen");
  });
  it("the app's own annotation, a constant, and a service that asks before it does anything", () => {
    const own = (inside: string) => with_("@StaffOnly", "@EnableMethodSecurity", { [`${J}StaffOnly.java`]: `@Retention(RetentionPolicy.RUNTIME)\n${inside}\npublic @interface StaffOnly {}\n` });
    expect(seen(own("@PreAuthorize(\"hasRole('STAFF')\")"))).toEqual(both("none seen", "checked"));
    expect(seen(own(""))).toEqual(NONE);
    const rights = { [`${J}Rights.java`]: "public final class Rights {\n  public static final String STAFF = \"hasRole('STAFF')\";\n  public static final String ALL = \"permitAll()\";\n}\n" };
    expect(seen(with_("@PreAuthorize(Rights.STAFF)", "@EnableMethodSecurity", rights))).toEqual(both("none seen", "checked"));
    expect(seen(with_("@PreAuthorize(Rights.ALL)", "@EnableMethodSecurity", rights))).toEqual(NONE);
    const service = (above: string) => with_("", "@EnableMethodSecurity", { [`${J}OrderController.java`]: ORDERS.replace("private final OrderRepository repository;", "private final OrderRepository repository;\n  private final OrderService service;").replace("repository.deleteById(id)", "service.drop(id)"), [`${J}OrderService.java`]: `@Service\npublic class OrderService {\n  ${above}\n  public void drop(Long id) { repository.deleteById(id); }\n}\n` });
    expect(seen(service("@PreAuthorize(\"hasRole('ADMIN')\")"))).toEqual(both("none seen", "checked"));
    expect(seen(service(""))).toEqual(NONE);
  });
  it("Shiro and Sa-Token: their rules, their annotations and their check in the handler", () => {
    const shiro = (last: string) => ({ "pom.xml": pom("shiro-spring-boot-web-starter"), ...APP, [`${J}OrderController.java`]: ORDERS, [`${J}Shiro.java`]: `@Configuration\npublic class Shiro {\n  @Bean public ShiroFilterFactoryBean filter(SecurityManager m) {\n    ShiroFilterFactoryBean bean = new ShiroFilterFactoryBean();\n    Map<String, String> map = new LinkedHashMap<>();\n    map.put("/login", "anon");\n    map.put("/**", "${last}");\n    bean.setFilterChainDefinitionMap(map);\n    return bean;\n  }\n}\n` });
    expect(seen(shiro("authc"))).toEqual(GATE);
    expect(seen(shiro("anon"))).toEqual(NONE);
    expect(seen({ ...shiro("anon"), [`${J}OrderController.java`]: ORDERS.replace("@DeleteMapping", '@RequiresRoles("admin")\n  @DeleteMapping') })).toEqual(both("none seen", "checked"));
    const token = { "pom.xml": pom("sa-token-spring-boot3-starter"), ...APP };
    const web = (paths: string) => ({ [`${J}Web.java`]: `@Configuration\npublic class Web implements WebMvcConfigurer {\n  public void addInterceptors(InterceptorRegistry registry) { registry.addInterceptor(new SaInterceptor(handle -> StpUtil.checkLogin())).addPathPatterns("${paths}"); }\n}\n` });
    expect(seen({ ...token, [`${J}OrderController.java`]: ORDERS, ...web("/**") })).toEqual(GATE);
    expect(seen({ ...token, [`${J}OrderController.java`]: ORDERS, ...web("/admin/**") })).toEqual(NONE);
    expect(seen({ ...token, [`${J}OrderController.java`]: ORDERS.replace("{ repository.deleteById(id);", "{ StpUtil.checkLogin(); repository.deleteById(id);") })).toEqual(both("none seen", "checked"));
  });
  it("Quarkus and Micronaut: their annotations work by themselves, and Micronaut asks everywhere else", () => {
    const fruits = '@Path("/fruits")\n@Authenticated\npublic class Fruits {\n  @GET\n  @PermitAll\n  public List<Fruit> all() { return Fruit.listAll(); }\n  @DELETE\n  @Path("{id}")\n  public void drop(Long id) { Fruit.deleteById(id); }\n}\n';
    expect(seen({ [`${J}Fruits.java`]: fruits, [`${J}Api.java`]: '@ApplicationPath("/api")\npublic class Api extends Application {\n}\n' })).toEqual({ "GET /api/fruits": "none seen", "DELETE /api/fruits/:id": "checked" });
    const books = "import io.micronaut.http.annotation.*;\n@Controller(\"/books\")\npublic class Books {\n  @Secured(SecurityRule.IS_ANONYMOUS)\n  @Get\n  public List<Book> all() { return repository.findAll(); }\n  @Delete(\"/{id}\")\n  public void drop(Long id) { repository.deleteById(id); }\n}\n";
    expect(seen({ "build.gradle": 'dependencies {\n  implementation("io.micronaut.security:micronaut-security-jwt")\n}\n', [`${J}Books.java`]: books })).toEqual({ "GET /books": "none seen", "DELETE /books/:id": "gate" });
    expect(seen({ "build.gradle": 'dependencies {\n  implementation("io.micronaut:micronaut-http-server-netty")\n}\n', [`${J}Books.java`]: books })).toEqual({ "GET /books": "none seen", "DELETE /books/:id": "none seen" });
  });
});

describe("genclass cyber doors, Java and Kotlin: which app it is", () => {
  const service = (dir: string) => ({ [`${dir}/${J}App.java`]: APP[`${J}App.java`], [`${dir}/${J}OrderController.java`]: ORDERS });
  it("Spring Security is brought by several starters, and not by one that is only managed, for tests or in a comment", () => {
    const of = (file: string, text: string) => seen({ [file]: text, ...APP, [`${J}OrderController.java`]: ORDERS });
    for (const name of ["spring-boot-starter-security", "spring-boot-starter-oauth2-resource-server", "spring-boot-starter-oauth2-client"]) expect(of("pom.xml", pom(name)), name).toEqual(GATE);
    expect(of("pom.xml", `<project><dependencyManagement>${pom("spring-boot-starter-security")}</dependencyManagement></project>`)).toEqual(NONE);
    expect(of("pom.xml", "<project><dependencies><dependency><artifactId>spring-boot-starter-security</artifactId><scope>test</scope></dependency></dependencies></project>")).toEqual(NONE);
    expect(of("build.gradle", "dependencies {\n  testImplementation 'org.springframework.boot:spring-boot-starter-security'\n}\n")).toEqual(NONE);
    expect(of("build.gradle.kts", "dependencies {\n  implementation(libs.spring.boot.starter.security)\n}\n")).toEqual(GATE);
  });
  it("a chain in a module counts for the app that takes the module in, through others too, and for no other", () => {
    const part = (name: string, ...takes: string[]) => `<project><groupId>s</groupId><artifactId>${name}</artifactId><dependencies>${takes.map((t) => `<dependency><groupId>s</groupId><artifactId>${t}</artifactId></dependency>`).join("")}</dependencies></project>`;
    const guard = { [`guard/${J}Security.java`]: chain(`http.authorizeHttpRequests(a -> a${REST});`)[`${J}Security.java`], "guard/pom.xml": part("guard", "spring-boot-starter-security") };
    expect(seen({ ...guard, "common/pom.xml": part("common", "guard"), "web/pom.xml": part("web", "common"), ...service("web") })).toEqual(GATE);
    expect(seen({ ...guard, "pom.xml": "<project><groupId>s</groupId><artifactId>all</artifactId><modules><module>guard</module><module>web</module></modules></project>", "web/pom.xml": part("web"), ...service("web") })).toEqual(NONE);
    const gradle = (line: string) => ({ [`guard/${J}Security.java`]: guard[`guard/${J}Security.java`], "guard/build.gradle.kts": "", "web/build.gradle.kts": `dependencies {\n  ${line}\n}\n`, ...service("web") });
    expect(seen(gradle("implementation(projects.guard)"))).toEqual(GATE);
    expect(seen(gradle('implementation(project(":guard"))'))).toEqual(GATE);
    expect(seen(gradle('testImplementation(project(":guard"))'))).toEqual(NONE);
  });
});

describe("genclass cyber doors, Java and Kotlin: the app's own check", () => {
  const plain = (files: Files) => ({ ...PLAIN, ...APP, [`${J}OrderController.java`]: ORDERS, ...files });
  const filter = (body: string, above = "@Component", more = "") => plain({ [`${J}AuthFilter.java`]: `${above}\npublic class AuthFilter extends OncePerRequestFilter {\n  ${more}\n  protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws IOException {\n    ${body}\n  }\n}\n` });
  const interceptor = (body: string, paths = "") => plain({ [`${J}Login.java`]: `public class Login implements HandlerInterceptor {\n  public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws Exception {\n    ${body}\n  }\n}\n`, [`${J}Web.java`]: `@Configuration\npublic class Web implements WebMvcConfigurer {\n  public void addInterceptors(InterceptorRegistry registry) { registry.addInterceptor(new Login())${paths}; }\n}\n` });
  it("a filter that turns away who has no token asks, one that lets him through does not", () => {
    const refuse = 'String token = request.getHeader("Authorization");\n    if (token == null || !tokens.valid(token)) { response.sendError(401); return; }\n    chain.doFilter(request, response);';
    expect(seen(filter(refuse))).toEqual(GATE);
    expect(seen(filter(`if (request.getRequestURI().startsWith("/login")) { chain.doFilter(request, response); return; }\n    ${refuse}`))).toEqual(GATE);
    expect(seen(filter(`if (request.getRequestURI().startsWith("/api")) { chain.doFilter(request, response); return; }\n    ${refuse}`))).toEqual(NONE);
    expect(seen(filter(refuse, "@Component", 'static final List<String> OPEN = List.of("/api/orders");\n  protected boolean shouldNotFilter(HttpServletRequest request) { return OPEN.contains(request.getServletPath()); }'))).toEqual(both("none seen", "gate"));
    expect(seen(filter('String token = request.getHeader("Authorization");\n    if (token != null) {\n      try { tokens.verify(token); } catch (Exception e) { response.sendError(401); return; }\n    }\n    chain.doFilter(request, response);'))).toEqual(NONE);
    // a limit on how often is no sign-in, by itself or before one, and a filter that nothing puts anywhere stands before nothing
    expect(seen(filter('if (!limiter.allow(request.getHeader("X-Forwarded-For"))) { response.setStatus(429); return; }\n    chain.doFilter(request, response);'))).toEqual(NONE);
    const often = "if (tries.incrementAndGet() > MOST) { response.sendError(429); return; }";
    expect(seen(filter(`${often}\n    chain.doFilter(request, response);`))).toEqual(NONE);
    expect(seen(filter(`${often}\n    ${refuse}`))).toEqual(GATE);
    expect(seen(filter(refuse, ""))).toEqual(NONE);
  });
  it("an interceptor asks at the addresses it is put before", () => {
    const refuse = 'if (request.getSession().getAttribute("user") == null) { response.sendRedirect("/login"); return false; }\n    return true;';
    expect(seen(interceptor(refuse))).toEqual(GATE);
    expect(seen(interceptor(refuse, '.addPathPatterns("/**").excludePathPatterns("/login", "/api/orders")'))).toEqual(both("none seen", "gate"));
    expect(seen(interceptor(refuse, '.addPathPatterns("/admin/**")'))).toEqual(NONE);
    expect(seen(interceptor('log.info(request.getHeader("Authorization"));\n    return true;'))).toEqual(NONE);
  });
  it("a check that looks for an annotation asks only where the annotation says so", () => {
    const need = interceptor('LoginRequired need = ((HandlerMethod) handler).getMethodAnnotation(LoginRequired.class);\n    if (need == null) return true;\n    if (request.getSession().getAttribute("user") == null) throw new UnauthorizedException();\n    return true;');
    expect(seen(need)).toEqual(NONE);
    expect(seen({ ...need, [`${J}OrderController.java`]: ORDERS.replace("@DeleteMapping", "@LoginRequired\n  @DeleteMapping") })).toEqual(both("none seen", "gate"));
  });
  it("a handler that turns a stranger away itself is checked, one that only looks is not", () => {
    const drop = (first: string) => plain({ [`${J}OrderController.java`]: ORDERS.replace("drop(@PathVariable Long id) {", `drop(@PathVariable Long id, HttpSession session, HttpServletRequest request) {\n    ${first}\n   `) });
    expect(seen(drop('if (session.getAttribute("user") == null) { throw new ResponseStatusException(HttpStatus.UNAUTHORIZED); }'))).toEqual(both("none seen", "checked"));
    expect(seen(drop('if (!repository.existsById(id)) { throw new ResponseStatusException(HttpStatus.NOT_FOUND); }'))).toEqual(NONE);
    expect(seen(drop('if (session.getAttribute("user") == null) return;'))).toEqual(both("none seen", "checked"));
    expect(seen(drop('if (session.getAttribute("beta") != null) return;'))).toEqual(NONE);
    // a check that comes after the work is none
    const service = { [`${J}OrderService.java`]: "@Service\npublic class OrderService {\n  public void drop(Long id) { repository.deleteById(id); }\n}\n" };
    const after = (lines: string) => ({ ...plain(service), [`${J}OrderController.java`]: ORDERS.replace("private final OrderRepository repository;", "private final OrderRepository repository;\n  private final OrderService service;").replace("drop(@PathVariable Long id) { repository.deleteById(id); }", `drop(@PathVariable Long id, HttpSession session) {\n    ${lines}\n  }`) });
    const check = 'if (session.getAttribute("user") == null) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);';
    expect(seen(after(`${check}\n    service.drop(id);`))).toEqual(both("none seen", "checked"));
    expect(seen(after(`service.drop(id);\n    ${check}`))).toEqual(NONE);
  });
});

describe("genclass cyber doors, Java and Kotlin: the app's settings", () => {
  const direct = (files: Files) => Object.fromEntries(handed(files).map((d) => [`${d.method} ${d.way}`, d.gate ? "gate" : d.unread ? "unread" : "open"]));
  it("open addresses that are kept in application.yml or application.properties are read there, and said to be unread without it", () => {
    const files = rules(`.requestMatchers(props.getOpen().toArray(new String[0])).permitAll()${REST}`, "private final Props props;", { [`${J}Props.java`]: '@ConfigurationProperties(prefix = "app.security")\npublic class Props {\n  private List<String> open;\n  public List<String> getOpen() { return open; }\n}\n' });
    const yml = (path: string) => ({ "src/main/resources/application.yml": `app:\n  security:\n    open:\n      - /login\n      - ${path}\n` });
    expect(direct({ ...files, ...yml("/docs/**") })).toEqual(GATE);
    expect(direct({ ...files, ...yml("/api/**") })).toEqual(both("open"));
    expect(direct({ ...files, "src/main/resources/application.properties": "app.security.open=/login,/api/orders\n" })).toEqual(both("open", "gate"));
    expect(direct(files)).toEqual(both("unread"));
    // another profile has a list of its own
    expect(direct({ ...files, ...yml("/docs/**"), "src/main/resources/application-prod.yml": "app:\n  security:\n    open: /api/**\n" })).toEqual(both("unread"));
  });
  it("Quarkus asks by its settings, for the longest path that fits", () => {
    const fruits = { "pom.xml": "<project><artifactId>q</artifactId><dependencies><dependency><artifactId>quarkus-oidc</artifactId></dependency></dependencies></project>", [`${J}Fruits.java`]: '@Path("/fruits")\npublic class Fruits {\n  @GET\n  public List<Fruit> all() { return Fruit.listAll(); }\n}\n' };
    const at = (...lines: string[]) => direct({ ...fruits, "src/main/resources/application.properties": lines.map((l) => `quarkus.http.auth.permission.${l}`).join("\n") });
    expect(at("all.paths=/*", "all.policy=authenticated")).toEqual({ "GET /fruits": "gate" });
    expect(at("all.paths=/*", "all.policy=authenticated", "free.paths=/fruits", "free.policy=permit")).toEqual({ "GET /fruits": "open" });
    expect(direct(fruits)).toEqual({ "GET /fruits": "open" });
  });
  it("files made to take for ever do not", () => {
    const before = process.cpuUsage();
    direct(chain(Array.from({ length: 4000 }, () => 'if (x) { http.authorizeHttpRequests(a -> a.requestMatchers("/a/**").permitAll()); }').join("\n")));
    direct(rules(`.requestMatchers(A0).permitAll()${REST}`, Array.from({ length: 4000 }, (_, i) => `static final String A${i} = A${i + 1} + A${i + 1};`).join("\n")));
    direct({ ...rules(REST), "build.gradle": "implementation( ".repeat(20_000), "x/pom.xml": "<!-- <dependency> <build>".repeat(20_000), "application.yml": "- ".repeat(20_000), "application.properties": "a.".repeat(50_000) });
    direct(chain(`http${"\n".repeat(50_000)}.x();`));
    direct({ [`${J}Many.java`]: `@RestController class Q {\n}\n${"class A {}\n".repeat(60_000)}` });
    // (and one that uses up what may be read still has its own addresses told)
    const many = Array.from({ length: 1500 }, (_, i) => `@GetMapping("/x${i}") void x${i}() { a${i}.c(); }`).join("\n");
    expect(Object.keys(direct({ [`${J}Many.java`]: `@RestController\nclass Q {\n${many}\n}\n` }))).toContain("GET /x1499");
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(6_000);
  });
});

describe("genclass cyber doors, Java and Kotlin: a stranger followed through the app's own code", () => {
  // (doors.mjs asks jvmDoors where a file names one of Spring's or JAX-RS's annotations)
  const web = (files: Files) => seen({ ...PLAIN, ...files });
  /** One way in, `GET /orders`, whose handler has this body; `more` stands beside it. */
  const one = (body: string, more = "", params = "HttpServletRequest request, HttpSession session") => web({ [`${J}Orders.java`]: `@RestController\nclass Orders {\n  @GetMapping("/orders")\n  Object all(${params}) {\n    ${body}\n  }\n  ${more}\n}\n` })["GET /orders"];
  const NOBODY = 'session.getAttribute("user") == null';
  const NO = "throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);";
  const front = (body: string) => web({ [`${J}Orders.java`]: ORDERS, [`${J}Auth.java`]: `@Component\nclass Auth extends OncePerRequestFilter {\n  protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws IOException {\n    ${body}\n  }\n}\n` });

  it("a no without an end is none: a missing return, a finally that goes on, an answer that is only made", () => {
    const no = 'if (!tokens.valid(request.getHeader("Authorization"))) { response.sendError(401);';
    expect(front(`${no} return; }\n    chain.doFilter(request, response);`)).toEqual(GATE);
    expect(front(`${no} }\n    chain.doFilter(request, response);`)).toEqual(NONE);
    expect(front(`${no} } else { chain.doFilter(request, response); }`)).toEqual(GATE);
    expect(front(`try { ${no} } } finally { chain.doFilter(request, response); }`)).toEqual(NONE);
    expect(front('try { if (request.getHeader("Authorization") == null) throw new IllegalStateException(); } catch (IllegalStateException e) { log.info("nobody"); }\n    chain.doFilter(request, response);')).toEqual(NONE);
    expect(one(`if (${NOBODY}) { return ResponseEntity.status(401).build(); }\n    return repository.findAll();`)).toBe("checked");
    expect(one(`if (${NOBODY}) { ResponseEntity.status(401).build(); }\n    return repository.findAll();`)).toBe("none seen");
  });
  it("a filter is followed by the name it has for what comes next, also into a method it hands that to", () => {
    const filter = (body: string, more = "") => web({ [`${J}Orders.java`]: ORDERS, [`${J}Auth.java`]: `@Component\nclass Auth implements Filter {\n  ${more}\n  public void doFilter(ServletRequest q, ServletResponse s, FilterChain rest) throws IOException, ServletException {\n    ${body}\n  }\n}\n` });
    const no = 'if (!tokens.valid(((HttpServletRequest) q).getHeader("Authorization"))) { ((HttpServletResponse) s).sendError(401); return; }';
    const on = "private void on(ServletRequest a, ServletResponse b, FilterChain c) throws IOException, ServletException { c.doFilter(a, b); }";
    expect(filter(`${no}\n    rest.doFilter(q, s);`)).toEqual(GATE);
    expect(filter("log.info(q.getRemoteAddr());\n    rest.doFilter(q, s);")).toEqual(NONE);
    expect(filter(`${no}\n    on(q, s, rest);`, on)).toEqual(GATE);
    expect(filter("on(q, s, rest);", on)).toEqual(NONE);
    expect(filter("helper.run(q, s, rest);")).toEqual(NONE);
    expect(filter("timer.record(() -> rest.doFilter(q, s));")).toEqual(NONE);
  });
  it("a check that is only put there sometimes, or by nobody, is not claimed", () => {
    const turn = "public class Login implements HandlerInterceptor {\n  public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws Exception {\n    if (request.getRemoteUser() == null) { response.sendError(401); return false; }\n    return true;\n  }\n}\n";
    const put = (body: string, above = "@Configuration") => web({ [`${J}Orders.java`]: ORDERS, [`${J}Login.java`]: turn, [`${J}Web.java`]: `${above}\npublic class Web implements WebMvcConfigurer {\n  public void addInterceptors(InterceptorRegistry registry) { ${body} }\n}\n` });
    expect(put("registry.addInterceptor(new Login());")).toEqual(GATE);
    expect(put("if (docs) { registry.addInterceptor(new Other()); } registry.addInterceptor(new Login());")).toEqual(GATE);
    expect(put("if (shut) { registry.addInterceptor(new Login()); }")).toEqual(NONE);
    expect(put("if (!shut) return; registry.addInterceptor(new Login());")).toEqual(NONE);
    expect(put("registry.addInterceptor(new Login());", "")).toEqual(NONE);
    const bean = (body: string, above = "@Bean") => web({ [`${J}Orders.java`]: ORDERS, [`${J}Auth.java`]: 'public class Auth extends OncePerRequestFilter {\n  protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws IOException {\n    if (request.getRemoteUser() == null) { response.sendError(401); return; }\n    chain.doFilter(request, response);\n  }\n}\n', [`${J}Web.java`]: `@Configuration\npublic class Web {\n  ${above}\n  FilterRegistrationBean<Auth> auth() {\n    var bean = new FilterRegistrationBean<>(new Auth());\n    ${body}\n    return bean;\n  }\n}\n` });
    expect(bean('bean.addUrlPatterns("/api/*");')).toEqual(GATE);
    expect(bean('bean.addUrlPatterns("/admin/*");')).toEqual(NONE);
    expect(bean("bean.setEnabled(shut);")).toEqual(NONE);
    expect(bean("", '@Bean @ConditionalOnProperty("auth.on")')).toEqual(NONE);
    expect(bean("", "")).toEqual(NONE);
  });
  it("a check in a method of the app's own asks where it is called for sure, and its no gets out", () => {
    const must = `void must(HttpServletRequest request) { if (!tokens.valid(request.getHeader("Authorization"))) ${NO} }`;
    expect(one("must(request); return repository.findAll();", must)).toBe("checked");
    expect(one("pool.submit(() -> must(request)); return repository.findAll();", must)).toBe("none seen");
    expect(one("fast.ifPresent(f -> must(request)); return repository.findAll();", must)).toBe("none seen");
    expect(one("try { must(request); } catch (Exception e) { log.warn(\"no\"); } return repository.findAll();", must)).toBe("none seen");
    expect(one("if (settings.strict()) { must(request); } return repository.findAll();", must)).toBe("none seen");
    // a yes or no counts where somebody reads it
    const known = 'boolean known(HttpServletRequest request) { return request.getSession().getAttribute("user") != null; }';
    expect(one("known(request); return repository.findAll();", known)).toBe("none seen");
    // a machine's key, asked for by a class of the project that throws
    const key = (inside: string) => web({ [`${J}Keys.java`]: `@Component\nclass Keys {\n  void check(String sent) {\n    ${inside}\n  }\n}\n`, [`${J}Jobs.java`]: '@RestController\nclass Jobs {\n  private final Keys keys;\n  @PostMapping("/jobs/run")\n  void run(@RequestHeader(value = "X-Job-Token", required = false) String token) {\n    keys.check(token);\n    repository.deleteAll();\n  }\n}\n' });
    expect(key('if (token == null || !token.equals(secret)) { throw new ResponseStatusException(HttpStatus.UNAUTHORIZED); }'.replaceAll("token", "sent"))).toEqual({ "POST /jobs/run": "checked" });
    expect(key('if (sent == null) { log.warn("no token"); }')).toEqual({ "POST /jobs/run": "none seen" });
  });
  it("a captcha, a CSRF token, a language or a basket does not say who it is", () => {
    const refuse = (what: string) => one(`if (${what} == null) ${NO}\n    return repository.findAll();`);
    expect(refuse('session.getAttribute("user")')).toBe("checked");
    for (const other of ['request.getHeader("X-Captcha-Token")', 'request.getHeader("X-CSRF-Token")', 'session.getAttribute("basket")', 'request.getHeader("Accept-Language")']) expect(refuse(other), other).toBe("none seen");
  });
  it("a sign-in, a sign-up, a sign-out and a page that only greets are no pages behind a sign-in", () => {
    const post = (body: string) => web({ [`${J}Door.java`]: `@RestController\nclass Door {\n  @PostMapping("/door")\n  Object door(@RequestBody Sent sent, HttpSession session) {\n    ${body}\n  }\n}\n` });
    const files = { ...PLAIN, [`${J}Door.java`]: '@RestController\nclass Door {\n  @PostMapping("/door")\n  Object door(@RequestBody Sent sent) {\n    User user = users.byMail(sent.mail());\n    if (user == null || !encoder.matches(sent.password(), user.hash())) { return ResponseEntity.status(401).build(); }\n    return tokens.create(user);\n  }\n}\n' };
    expect(seen(files)).toEqual({ "POST /door": "secret" });
    expect(why(files)).toBe("the password or code that is sent");
    for (const open of ["return users.save(new User(sent.mail(), encoder.encode(sent.password())));", "session.invalidate(); return null;", `if (${NOBODY}) { return "hello"; } return "hello again";`]) expect(post(open), open).toEqual({ "POST /door": "none seen" });
    expect(post(`if (${NOBODY}) { ${NO} } return users.save(sent);`)).toEqual({ "POST /door": "checked" });
  });
  it("the page a chain sends to for signing in is open where it is let in, and only there", () => {
    const page = (form: string) => seen(chain(`http.authorizeHttpRequests(a -> a${REST}).formLogin(f -> f${form});`, "", { [`${J}OrderController.java`]: ORDERS, [`${J}Enter.java`]: '@Controller\nclass Enter {\n  @GetMapping("/enter")\n  String enter() { return "enter"; }\n}\n' }));
    expect(page('.loginPage("/enter").permitAll()')).toEqual({ ...GATE, "GET /enter": "none seen" });
    expect(page('.loginPage("/enter")')).toEqual({ ...GATE, "GET /enter": "gate" });
    expect(page('.loginPage("/other").permitAll()')).toEqual({ ...GATE, "GET /enter": "gate" });
  });
  it("a bean that is asked by @PreAuthorize is read: one that never looks who it is asks for nobody", () => {
    const may = (inside: string, call = "authentication, #id") => {
      const files = chain("http.authorizeHttpRequests(a -> a.anyRequest().permitAll());", "", { [`${J}OrderController.java`]: ORDERS.replace("@DeleteMapping", `@PreAuthorize("@rights.may(${call})")\n  @DeleteMapping`), [`${J}Rights.java`]: `@Component("rights")\nclass OrderRights {\n  ${inside}\n}\n` }, "@EnableMethodSecurity");
      return seen(files)["DELETE /api/orders/:id"];
    };
    expect(may("public boolean may(Authentication who, Long id) { return repository.owner(id).equals(who.getName()); }")).toBe("checked");
    expect(may("public boolean may(Authentication who, Long id) { return true; }")).toBe("none seen");
    // (a stranger is somebody to Spring: "anonymousUser", who counts as authenticated)
    expect(may("public boolean may(Authentication who, Long id) { return who != null && who.isAuthenticated(); }")).toBe("none seen");
    expect(may("public boolean may(Long id) { return repository.isPublic(id); }", "#id")).toBe("none seen");
    // (what is compared with what anybody can send)
    const by = (words: string) => seen(chain("http.authorizeHttpRequests(a -> a.anyRequest().permitAll());", "", { [`${J}OrderController.java`]: ORDERS.replace("@DeleteMapping", `@PreAuthorize("${words}")\n  @DeleteMapping`) }, "@EnableMethodSecurity"))["DELETE /api/orders/:id"];
    expect(by("#id == 1")).toBe("none seen");
    expect(by("#id == principal.id")).toBe("checked");
  });
  it("a name the whole app stands under is part of getRequestURI(), and not of getServletPath()", () => {
    const at = (how: string, yml: Files = {}) => seen({ ...PLAIN, ...yml, [`${J}Orders.java`]: ORDERS, [`${J}Auth.java`]: `@Component\nclass Auth extends OncePerRequestFilter {\n  protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws IOException {\n    if (request.${how}().startsWith("/api") && !tokens.valid(request.getHeader("Authorization"))) { response.sendError(401); return; }\n    chain.doFilter(request, response);\n  }\n}\n` });
    const under = { "src/main/resources/application.yml": "server:\n  servlet:\n    context-path: /shop\n" };
    expect(at("getRequestURI")).toEqual(GATE);
    // (the address it is shown at starts with that name, the rules are asked without it)
    const shop = (is: string) => ({ "GET /shop/api/orders": is, "DELETE /shop/api/orders/:id": is });
    expect(at("getRequestURI", under)).toEqual(shop("none seen"));
    expect(at("getServletPath", under)).toEqual(shop("gate"));
    expect(seen(rules(`.requestMatchers("/shop/api/**").permitAll()${REST}`, "", under))).toEqual(shop("gate"));
    expect(seen(rules(`.requestMatchers("/api/**").permitAll()${REST}`, "", under))).toEqual(shop("none seen"));
  });
});

describe("genclass cyber doors, Java and Kotlin: ways in that are told in code", () => {
  const build = (...names: string[]) => ({ "build.gradle.kts": `dependencies {\n${names.map((n) => `  implementation("${n}")\n`).join("")}}\n` });
  it("Spring's functional routes are listed with their prefixes, and the chain is asked for them", () => {
    const routes = '@Configuration\nclass Routes {\n  @Bean RouterFunction<ServerResponse> all(Shelf shelf) {\n    return RouterFunctions.route()\n      .path("/shelf", b -> b.GET("", shelf::all).nest(accept(APPLICATION_JSON), n -> n.DELETE("/{id}", shelf::drop)))\n      .POST("/notes", shelf::add).build();\n  }\n}\n';
    const shelf = "@Component\nclass Shelf {\n  ServerResponse all(ServerRequest r) { return ServerResponse.ok().body(repository.findAll()); }\n  ServerResponse add(ServerRequest r) { repository.save(r.body(Note.class)); return ServerResponse.ok().build(); }\n  ServerResponse drop(ServerRequest r) { repository.deleteById(r.pathVariable(\"id\")); return ServerResponse.ok().build(); }\n}\n";
    const by = (list: string) => seen({ ...rules(list), [`${J}OrderController.java`]: "", [`${J}Routes.java`]: routes, [`${J}Shelf.java`]: shelf });
    expect(by(REST)).toEqual({ "GET /shelf": "gate", "DELETE /shelf/:id": "gate", "POST /notes": "gate" });
    expect(by(`.requestMatchers("/shelf/*").permitAll()${REST}`)).toEqual({ "GET /shelf": "gate", "DELETE /shelf/:id": "none seen", "POST /notes": "gate" });
    expect(by(".anyRequest().permitAll()")).toEqual({ "GET /shelf": "none seen", "DELETE /shelf/:id": "none seen", "POST /notes": "none seen" });
  });
  it("a filter of functional routes stands before its own part, and not before the next one", () => {
    const two = (filter: string) => seen({ ...PLAIN, [`${J}Routes.java`]: `@Configuration\nclass Routes {\n  @Bean RouterFunction<ServerResponse> all(Shelf shelf) {\n    return route().path("/in", b -> b.GET("/a", shelf::all).filter((request, next) -> ${filter})).GET("/out", shelf::all).build();\n  }\n}\n`, [`${J}Shelf.java`]: "@Component\nclass Shelf {\n  ServerResponse all(ServerRequest r) { return ServerResponse.ok().body(repository.findAll()); }\n}\n" });
    expect(two('!tokens.valid(request.headers().firstHeader("Authorization")) ? ServerResponse.status(401).build() : next.handle(request)')).toEqual({ "GET /in/a": "gate", "GET /out": "none seen" });
    expect(two('{ log.info(request.headers().firstHeader("Authorization")); return next.handle(request); }')).toEqual({ "GET /in/a": "none seen", "GET /out": "none seen" });
  });
  it("Kotlin's router { } is read the same way", () => {
    const by = (last: string) => seen({ ...kotlin(`@Bean\n  fun chain(http: ServerHttpSecurity): SecurityWebFilterChain =\n    http.authorizeExchange { it.pathMatchers("/shelf/open").permitAll().anyExchange().${last}() }.build()`), [`${J}OrderController.java`]: "", [`${K}Routes.kt`]: '@Configuration\nclass Routes(private val shelf: Shelf) {\n  @Bean\n  fun all() = coRouter {\n    "/shelf".nest {\n      GET("", shelf::all)\n      GET("/open", shelf::all)\n    }\n  }\n}\n' });
    expect(by("authenticated")).toEqual({ "GET /shelf": "gate", "GET /shelf/open": "none seen" });
    expect(by("permitAll")).toEqual({ "GET /shelf": "none seen", "GET /shelf/open": "none seen" });
  });
  it("Ktor: what stands in authenticate { } asks, unless it is optional or put there by a condition", () => {
    const app = (inside: string, more = "") => seen({ ...build("io.ktor:ktor-server-auth:3.0.0"), [`${K}App.kt`]: `fun Application.module() {\n  install(Authentication) { bearer("staff") { } }\n  routing {\n    ${inside}\n  }\n}\n${more}` });
    const get = 'get("/shelf") { call.respond(shelf.all()) }';
    expect(app(`authenticate("staff") { ${get} }\n    get("/out") { call.respond(shelf.all()) }`)).toEqual({ "GET /shelf": "checked", "GET /out": "none seen" });
    expect(app(`authenticate("staff", optional = true) { ${get} }`)).toEqual({ "GET /shelf": "none seen" });
    expect(app('authenticate("staff") { shelf() }', `fun Route.shelf() {\n  ${get}\n}\n`)).toEqual({ "GET /shelf": "checked" });
    expect(app("shelf()", `fun Route.shelf() {\n  ${get}\n}\n`)).toEqual({ "GET /shelf": "none seen" });
    expect(app(`if (shut) { authenticate("staff") { ${get} } } else { ${get} }`)).toEqual({ "GET /shelf": "none seen" });
    const own = (after: string) => app(`get("/shelf") {\n      if (call.sessions.get<Member>() == null) { call.respond(HttpStatusCode.Unauthorized)${after} }\n      shelf.clear()\n      call.respond(shelf.all())\n    }`);
    expect(own("; return@get")).toEqual({ "GET /shelf": "checked" });
    expect(own("")).toEqual({ "GET /shelf": "none seen" });
  });
  it("Ktor: a signature that the handler compares itself, and what becomes of it", () => {
    const hook = (check: string) => {
      const [d] = doors.doors(repoOf({ ...build("io.ktor:ktor-server-core:3.0.0"), [`${K}App.kt`]: `fun Application.module() {\n  routing {\n    post("/webhook") {\n      val payload = call.receiveText()\n      val signature = call.request.headers["X-Hub-Signature-256"] ?: return@post call.respond(HttpStatusCode.Unauthorized)\n      val mac = Mac.getInstance("HmacSHA256")\n      mac.init(SecretKeySpec(System.getenv("HOOK_SECRET").toByteArray(), "HmacSHA256"))\n      val expected = "sha256=" + mac.doFinal(payload.toByteArray()).toHexString()\n      ${check}\n      Orders.insert { it[body] = payload }\n      call.respondText("ok")\n    }\n  }\n}\n` })).doors;
      return [d.way, d.auth];
    };
    const same = "MessageDigest.isEqual(expected.toByteArray(), signature.toByteArray())";
    for (const check of [`if (!${same}) return@post call.respond(HttpStatusCode.Unauthorized)`, `if (!${same}) {\n        call.respond(HttpStatusCode.Unauthorized)\n        return@post\n      }`]) expect(["signature", "checked"], check).toContain(hook(check)[1]);
    for (const check of [`if (!${same}) logger.warn("bad signature")`, same, `if (!${same}) call.respond(HttpStatusCode.Unauthorized)`, ""]) expect(hook(check), check).toEqual(["/webhook", "none seen"]);
  });
  it("a reason never shows a text of the code that may be a key, and the names of roles stay", () => {
    const KEY = "bluepearsummer";
    const mark = (text: string) => why({ ...SECURED, ...APP, [`${J}OrderController.java`]: `@RestController\npublic class OrderController {\n  @PreAuthorize(${text})\n  @DeleteMapping("/api/orders/{id}")\n  public void drop(@PathVariable Long id) { repository.deleteById(id); }\n}\n`, [`${J}Security.java`]: "@Configuration\n@EnableMethodSecurity\npublic class Security {\n  @Bean SecurityFilterChain chain(HttpSecurity http) throws Exception { http.authorizeHttpRequests(a -> a.anyRequest().permitAll()); return http.build(); }\n}\n" });
    expect(mark("\"hasRole('ADMIN')\"")).toBe("@PreAuthorize(\"hasRole('ADMIN')\")");
    expect(mark(`"hasRole('ADMIN') and #key == '${KEY}'"`)).toBe('@PreAuthorize("[hidden]")');
    const dark = why(chain(`if (Lib.open("${KEY}")) { http.authorizeHttpRequests(a -> a${REST}); } else { http.authorizeHttpRequests(a -> a.anyRequest().permitAll()); }`));
    expect(dark).not.toContain(KEY);
    expect(dark).toContain('Lib.open("[hidden]")');
  });
  it("Javalin: before(...) asks at its own addresses, after(...) never does, and roles are the manager's", () => {
    const app = (lines: string) => seen({ ...build("io.javalin:javalin:6.1.0"), [`${J}Main.java`]: `class Main {\n  public static void main(String[] args) {\n    Javalin app = Javalin.create();\n    ${lines}\n    app.start(7000);\n  }\n}\n` });
    const no = '{ if (ctx.sessionAttribute("user") == null) throw new UnauthorizedResponse(); }';
    const two = 'app.get("/in/a", ctx -> ctx.json(shelf.all())); app.get("/out", ctx -> ctx.json(shelf.all()));';
    expect(app(`app.before("/in/*", ctx -> ${no}); ${two}`)).toEqual({ "GET /in/a": "gate", "GET /out": "none seen" });
    expect(app(`${two} app.after("/in/*", ctx -> ${no});`)).toEqual({ "GET /in/a": "none seen", "GET /out": "none seen" });
    expect(app(`app.before("/in", ctx -> ${no}); ${two}`)).toEqual({ "GET /in/a": "none seen", "GET /out": "none seen" });
    expect(app(`Javalin other = Javalin.create(); other.before(ctx -> ${no}); ${two}`)).toEqual({ "GET /in/a": "none seen", "GET /out": "none seen" });
    // (a role that nothing looks at is a word)
    expect(app('app.get("/in/a", ctx -> ctx.json(shelf.all()), Role.STAFF);')).toEqual({ "GET /in/a": "none seen" });
  });
  it("servlets: a @WebFilter for their address, and the check they make themselves", () => {
    const servlet = (body: string, files: Files = {}) => seen({ "pom.xml": "<project><dependencies><dependency><artifactId>jakarta.servlet-api</artifactId></dependency></dependencies></project>", ...files, [`${J}Shelf.java`]: `@WebServlet("/shelf/all")\npublic class Shelf extends HttpServlet {\n  protected void doGet(HttpServletRequest request, HttpServletResponse response) throws IOException {\n    ${body}\n    response.getWriter().print(shelf.all());\n  }\n}\n` });
    const filter = (path: string) => ({ [`${J}Auth.java`]: `@WebFilter("${path}")\npublic class Auth implements Filter {\n  public void doFilter(ServletRequest q, ServletResponse s, FilterChain chain) throws IOException, ServletException {\n    HttpServletRequest request = (HttpServletRequest) q;\n    if (request.getSession().getAttribute("user") == null) { ((HttpServletResponse) s).sendRedirect("/login"); return; }\n    chain.doFilter(q, s);\n  }\n}\n` });
    expect(servlet("", filter("/shelf/*"))).toEqual({ "GET /shelf/all": "gate" });
    expect(servlet("", filter("/shelf"))).toEqual({ "GET /shelf/all": "none seen" });
    expect(servlet("if (request.getUserPrincipal() == null) { response.sendError(401); return; }")).toEqual({ "GET /shelf/all": "checked" });
    expect(servlet('if (request.getUserPrincipal() == null) { response.setHeader("WWW-Authenticate", "Basic"); }')).toEqual({ "GET /shelf/all": "none seen" });
  });
});

describe("genclass cyber doors, Java and Kotlin: Quarkus, Micronaut and JAX-RS by their settings and filters", () => {
  const quarkus = (lines: string[], more: Files = {}) => seen({ "pom.xml": "<project><dependencies><dependency><artifactId>quarkus-oidc</artifactId></dependency></dependencies></project>", "src/main/resources/application.properties": lines.join("\n"), [`${J}Fruits.java`]: '@Path("/fruits")\npublic class Fruits {\n  @GET\n  public List<Fruit> all() { return Fruit.listAll(); }\n  @POST\n  public void add(Fruit f) { f.persist(); }\n}\n', ...more });
  const both_ = (get: string, post = get) => ({ "GET /fruits": get, "POST /fruits": post });
  it("Quarkus: the path itself, everything below it, the methods, and what only developers have", () => {
    const rule = (path: string, ...more: string[]) => [`quarkus.http.auth.permission.a.paths=${path}`, "quarkus.http.auth.permission.a.policy=authenticated", ...more];
    expect(quarkus(rule("/fruits/*"))).toEqual(both_("gate"));
    expect(quarkus(rule("/fruit"))).toEqual(both_("none seen"));
    expect(quarkus(rule("/fruits/*").map((l) => `%dev.${l}`))).toEqual(both_("none seen"));
    expect(quarkus(rule("/fruits/*").map((l) => `%prod.${l}`))).toEqual(both_("gate"));
  });
  it("a filter that aborts asks, one for some methods asks for those, and one that forgets to abort does not", () => {
    const filter = (body: string, above = "@Provider") => quarkus([], { [`${J}Auth.java`]: `${above}\npublic class Auth implements ContainerRequestFilter {\n  public void filter(ContainerRequestContext context) {\n    ${body}\n  }\n}\n` });
    const no = 'if (!tokens.valid(context.getHeaderString("Authorization"))) { context.abortWith(Response.status(401).build()); }';
    expect(filter(no)).toEqual(both_("gate"));
    expect(filter(`if (context.getMethod().equals("GET")) { return; }\n    ${no}`)).toEqual(both_("none seen", "gate"));
    expect(filter(no.replace("context.abortWith(Response.status(401).build());", "Response.status(401).build();"))).toEqual(both_("none seen"));
    expect(filter(no, "")).toEqual(both_("none seen"));
  });
  it("Quarkus: a handler that asks its identity", () => {
    const own = (then: string) => quarkus([], { [`${J}Fruits.java`]: `@Path("/fruits")\npublic class Fruits {\n  @Inject SecurityIdentity identity;\n  @GET\n  public List<Fruit> all() {\n    if (identity.isAnonymous()) { ${then} }\n    return Fruit.listAll();\n  }\n}\n` });
    expect(own("throw new UnauthorizedException();")).toEqual({ "GET /fruits": "checked" });
    expect(own('log.info("nobody");')).toEqual({ "GET /fruits": "none seen" });
  });
  it("Micronaut: the settings' list of addresses, and a security that is switched off", () => {
    const app = (yml: string) => seen({ "build.gradle": 'dependencies {\n  implementation("io.micronaut.security:micronaut-security-jwt")\n}\n', "src/main/resources/application.yml": `micronaut:\n  security:\n${yml}`, [`${J}Books.java`]: 'import io.micronaut.http.annotation.*;\n@Controller("/books")\npublic class Books {\n  @Get\n  public List<Book> all() { return repository.findAll(); }\n}\n' });
    const map = (path: string, who: string) => `    intercept-url-map:\n      - pattern: ${path}\n        access:\n          - ${who}\n`;
    expect(app(map("/books/**", "isAnonymous()"))).toEqual({ "GET /books": "none seen" });
    expect(app(map("/books/**", "isAuthenticated()"))).toEqual({ "GET /books": "gate" });
    expect(app(map("/files/**", "isAnonymous()"))).toEqual({ "GET /books": "gate" });
    expect(app("    enabled: false\n")).toEqual({ "GET /books": "none seen" });
  });
  it("JAX-RS: @RolesAllowed asks where something reads it", () => {
    const app = (line: string) => seen({ "pom.xml": "<project><dependencies><dependency><artifactId>jersey-server</artifactId></dependency></dependencies></project>", [`${J}App.java`]: `public class App extends ResourceConfig {\n  public App() {\n    register(Fruits.class);\n    ${line}\n  }\n}\n`, [`${J}Fruits.java`]: '@Path("/fruits")\npublic class Fruits {\n  @GET\n  @RolesAllowed("staff")\n  public List<Fruit> all() { return shelf.all(); }\n}\n' });
    expect(app("register(RolesAllowedDynamicFeature.class);")).toEqual({ "GET /fruits": "checked" });
    expect(app("")).toEqual({ "GET /fruits": "none seen" });
  });
  it("the words by which an app in Java or Kotlin is known to have ways in", () => {
    for (const text of ["@RestController class A {}", "RouterFunction<ServerResponse> r()", "coRouter {", "routing {", "Javalin.create()", '@WebServlet("/a")', '@Path("/a")', "@RepositoryRestResource"]) expect(JVM_WAYS.test(text), text).toBe(true);
    for (const text of ["class Router {}", "@Service class A {}", "val routing = 1"]) expect(JVM_WAYS.test(text), text).toBe(false);
  });
  it("long files of these kinds are read in good time", () => {
    const before = process.cpuUsage();
    const many = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => line(i)).join("\n");
    seen({ [`${K}A.kt`]: `fun Application.module() { routing {\n${many(2000, (i) => `get("/a${i}") { if (call.principal<Me>() == null) return@get call.respond(HttpStatusCode.Unauthorized); call.respond(x) }`)}\n} }\n` });
    seen({ [`${K}B.kt`]: `@RestController\nclass B {\n  @GetMapping("/b") fun b(): Int { ${"if (a) 1 else ".repeat(20_000)} 2 }\n}\n` });
    seen({ ...PLAIN, [`${J}C.java`]: `@RestController\nclass C {\n${many(2000, (i) => `@GetMapping("/c${i}") Object c${i}(HttpSession s) { return c${i + 1}(s); }`)}\n}\n` });
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(6_000);
  });
});

describe("genclass cyber doors, Java and Kotlin: a check that is written and does not stand there", () => {
  const poms = (...names: string[]) => ({ "pom.xml": `<project><dependencies>${names.map((n) => `<dependency><artifactId>${n}</artifactId></dependency>`).join("")}</dependencies></project>` });
  const orders = { [`${J}Orders.java`]: ORDERS };
  const NOBODY = 'request.getSession().getAttribute("user") == null';
  const filter = (above = "", name = "Auth") => ({ [`${J}${name}.java`]: `${above}\npublic class ${name} extends OncePerRequestFilter {\n  protected void doFilterInternal(HttpServletRequest request, HttpServletResponse response, FilterChain chain) throws IOException {\n    if (${NOBODY}) { response.sendError(401); return; }\n    chain.doFilter(request, response);\n  }\n}\n` });
  const config = (body: string, name = "Web") => ({ [`${J}${name}.java`]: `@Configuration\npublic class ${name} {\n  ${body}\n}\n` });
  const put = (name: string, pattern: string) => `@Bean FilterRegistrationBean<Auth> ${name}() { FilterRegistrationBean<Auth> bean = new FilterRegistrationBean<>(new Auth()); bean.addUrlPatterns(${pattern}); return bean; }`;

  it("only what brings Spring Security's own settings asks for a sign-in by itself", () => {
    const by = (name: string) => seen({ "pom.xml": pom(name), ...APP, ...orders });
    for (const name of ["spring-boot-starter-security", "spring-boot-starter-oauth2-resource-server"]) expect(by(name), name).toEqual(GATE);
    for (const name of ["spring-security-crypto", "spring-security-core", "spring-security-test"]) expect(by(name), name).toEqual(NONE);
  });
  it("a servlet's pattern: /x/* is all below it, /x/** is an address nobody asks for", () => {
    const by = (pattern: string) => seen({ ...PLAIN, ...orders, ...filter(), ...config(put("one", pattern)) });
    expect(by('"/api/*"')).toEqual(GATE);
    expect(by('"/api/**"')).toEqual(NONE);
    expect(by('"/api/orders"')).toEqual(both("gate", "none seen"));
    // (the same filter put there twice counts at both places)
    expect(seen({ ...PLAIN, ...orders, ...filter(), ...config(`${put("one", '"/files/*"')}\n  ${put("two", '"/api/*"')}`) })).toEqual(GATE);
    expect(seen({ ...PLAIN, ...orders, ...filter(), ...config(`${put("one", '"/files/*"')}\n  ${put("two", '"/pages/*"')}`) })).toEqual(NONE);
  });
  it("a check that looks for an annotation on the method does not see the one on the class", () => {
    const by = (look: string, top: string, one: string) => seen({
      ...PLAIN, [`${J}Orders.java`]: ORDERS.replace("@RequestMapping", `${top}\n@RequestMapping`).replace("@DeleteMapping", `${one}\n  @DeleteMapping`), [`${J}Members.java`]: "public @interface Members {}\n",
      [`${J}Login.java`]: `@Component\npublic class Login implements HandlerInterceptor {\n  public boolean preHandle(HttpServletRequest request, HttpServletResponse response, Object handler) throws IOException {\n    HandlerMethod m = (HandlerMethod) handler;\n    if (${look}) return true;\n    if (${NOBODY}) { response.sendError(401); return false; }\n    return true;\n  }\n}\n`,
      [`${J}Web.java`]: "@Configuration\npublic class Web implements WebMvcConfigurer {\n  private final Login login;\n  public void addInterceptors(InterceptorRegistry registry) { registry.addInterceptor(login); }\n}\n",
    });
    const [method, type] = ["m.getMethodAnnotation(Members.class) == null", "!m.getBeanType().isAnnotationPresent(Members.class)"];
    expect(by(method, "@Members", "")).toEqual(NONE);
    expect(by(method, "", "@Members")).toEqual(both("none seen", "gate"));
    expect(by(type, "", "@Members")).toEqual(NONE);
    expect(by(type, "@Members", "")).toEqual(GATE);
  });
  it("a filter of JAX-RS that the app's own list leaves out is not there", () => {
    const by = (list: string) => seen({
      ...poms("jersey-container-servlet"), [`${J}Fruits.java`]: '@Path("/fruits")\npublic class Fruits {\n  @GET public Object all() { return repository.findAll(); }\n}\n',
      [`${J}Rest.java`]: `public class Rest extends ResourceConfig {\n  public Rest() { ${list} }\n}\n`,
      [`${J}In.java`]: "package shop;\n@Provider\npublic class In implements ContainerRequestFilter {\n  @Context SecurityContext who;\n  public void filter(ContainerRequestContext c) { if (who.getUserPrincipal() == null) c.abortWith(Response.status(401).build()); }\n}\n",
    })["GET /fruits"];
    expect(by("register(Fruits.class); register(In.class);")).toBe("gate");
    expect(by('packages("shop");')).toBe("gate");
    expect(by("register(Fruits.class);")).toBe("none seen");
    expect(by('packages("store.web"); register(Fruits.class);')).toBe("none seen");
  });
  it("what switches the annotations on, and a chain, count where Spring looks for them", () => {
    const right = (files: Files) => seen(rules(".anyRequest().permitAll()", "", { [`${J}OrderController.java`]: ORDERS.replace("@RequestMapping", '@PreAuthorize("isAuthenticated()")\n@RequestMapping'), ...files }));
    expect(right({ [`${J}Rights.java`]: "@Configuration\n@EnableMethodSecurity\npublic class Rights {}\n" })).toEqual(both("checked"));
    expect(right({ [`${J}Rights.java`]: "@EnableMethodSecurity\npublic class Rights {}\n" })).toEqual(NONE);
    const sec = (at: string) => `package ${at};\n@Configuration\npublic class Sec {\n  @Bean SecurityFilterChain c(HttpSecurity http) throws Exception { return http.authorizeHttpRequests(a -> a${REST}).build(); }\n}\n`;
    const app = (above: string, at: string) => seen({ ...SECURED, "src/main/java/shop/web/App.java": `package shop.web;\n${above}\npublic class App { public static void main(String[] a) { SpringApplication.run(App.class, a); } }\n`, "src/main/java/shop/web/Orders.java": `package shop.web;\n${ORDERS}`, "src/main/java/shop/web/Free.java": sec("shop.web").replace("authenticated", "permitAll").replace("class Sec", "class Free").replace("@Bean", '@Bean @Order(9)'), [`src/main/java/${at.replace(/\./g, "/")}/Sec.java`]: sec(at).replace("@Bean", "@Bean @Order(1)") });
    expect(app("@SpringBootApplication", "shop.web.rules")).toEqual(GATE);
    expect(app("@SpringBootApplication", "shop.rules")).toEqual(NONE);
    expect(app('@SpringBootApplication(scanBasePackages = "shop")', "shop.rules")).toEqual(GATE);
  });
  it("Micronaut's annotations ask where its security is taken in, and not by their own", () => {
    const by = (...names: string[]) => seen({ ...poms("micronaut-http-server-netty", ...names), [`${J}Books.java`]: '@Controller("/books")\npublic class Books {\n  @Secured("BOSS") @Get public Object all() { return repository.findAll(); }\n}\n' });
    expect(by("micronaut-security-annotations")).toEqual({ "GET /books": "none seen" });
    expect(by("micronaut-security-annotations", "micronaut-security-jwt")).toEqual({ "GET /books": "checked" });
  });
  it("an aspect stands before what its pointcut names", () => {
    const by = (cut: string) => seen({ "pom.xml": pom("spring-boot-starter-aop"), [`${J}OrderController.java`]: `package shop;\n${ORDERS}`, [`${J}Known.java`]: `package shop;\n@Aspect\n@Component\npublic class Known {\n  private final HttpSession session;\n  @Before("${cut}")\n  public void look() { if (session.getAttribute("user") == null) throw new ResponseStatusException(HttpStatus.UNAUTHORIZED); }\n}\n` });
    expect(by("within(shop.OrderController)")).toEqual(GATE);
    expect(by("within(shop.FileController)")).toEqual(NONE);
    expect(by("execution(* shop..*Controller.drop(..))")).toEqual(both("none seen", "gate"));
    expect(by("execution(* shop..*Controller.*(..)) && !execution(* shop..*Controller.all(..))")).toEqual(both("none seen", "gate"));
  });
  it("Ktor: a provider that lets in every name and password is no sign-in", () => {
    const by = (validate: string) => seen({ "build.gradle.kts": 'dependencies {\n  implementation("io.ktor:ktor-server-auth:3.0.0")\n}\n', [`${K}App.kt`]: `fun Application.module() {\n  install(Authentication) { basic("staff") { validate { ${validate} } } }\n  routing { authenticate("staff") { get("/shelf") { call.respond(shelf.all()) } } }\n}\n` });
    for (const open of ["UserIdPrincipal(it.name)", "credentials -> UserIdPrincipal(credentials.name)"]) expect(by(open), open).toEqual({ "GET /shelf": "none seen" });
    for (const shut of ["if (it.password == key) UserIdPrincipal(it.name) else null", "table.authenticate(it)", 'UserIdPrincipal("staff").takeIf { _ -> it.password == key }']) expect(by(shut), shut).toEqual({ "GET /shelf": "checked" });
  });
});

describe("genclass cyber doors, Java and Kotlin: what a stranger sends", () => {
  const desk = (method: string, fields = "", more: Files = {}) => ({ ...PLAIN, [`${J}Desk.java`]: `@RestController\npublic class Desk {\n  private final PasswordEncoder encoder;\n  ${fields}\n  ${method}\n}\n`, ...more });
  /** The one way in of a controller with this method. */
  const door = (method: string, fields = "", more: Files = {}) => doors.doors(repoOf(desk(method, fields, more))).doors[0];
  const auth = (method: string, fields = "", more: Files = {}) => door(method, fields, more).auth;
  const NO = "throw new ResponseStatusException(HttpStatus.UNAUTHORIZED);";

  it("a header or a cookie that only has to be there, or to say yes, turns nobody away", () => {
    const by = (test: string) => door(`@GetMapping("/orders") Object all(HttpServletRequest request) { if (${test}) ${NO} return repository.findAll(); }`);
    for (const open of ['request.getHeader("Authorization") == null', '!request.getHeader("Authorization").startsWith("Bearer ")', '!"admin".equals(request.getHeader("X-User-Role"))']) expect(by(open), open).toMatchObject({ auth: "none seen", by: expect.stringContaining("never whether what is in it is true") });
    for (const shut of ['!tokens.valid(request.getHeader("Authorization"))', 'request.getSession().getAttribute("user") == null', '!"admin".equals(request.getSession().getAttribute("role"))']) expect(by(shut).auth, shut).toBe("checked");
  });
  it("a sign-in checks a password, however that is written", () => {
    const by = (body: string, more: Files = {}) => auth(`@PostMapping("/login") public ResponseEntity<String> in(@RequestBody Login form) { ${body} }`, "", more);
    const then = "return ResponseEntity.ok(tokens.make(m));";
    for (const test of ["!encoder.matches(form.password(), m.getHash())", "!people.matches(form.password(), m.getHash())", "!m.getHash().equals(DigestUtils.sha256Hex(form.password()))", "!m.getOtp().equals(form.otp())"]) expect(by(`Member m = people.findByEmail(form.email()); if (m == null || ${test}) return ResponseEntity.status(401).build(); ${then}`), test).toBe("secret");
    expect(by(`Member m = people.findByEmailAndPassword(form.email(), form.password()); if (m == null) ${NO} ${then}`)).toBe("secret");
    expect(by("return people.findByEmail(form.email()).filter(m -> encoder.matches(form.password(), m.getHash())).map(m -> ResponseEntity.ok(tokens.make(m))).orElse(ResponseEntity.status(401).build());")).toBe("secret");
    // (a sign-up looks at the password too, and lets everybody in)
    for (const open of ["if (form.password().length() < 8) return ResponseEntity.badRequest().build();", "if (!policy.check(form.password(), form.email())) return ResponseEntity.badRequest().build();", "if (!form.password().equals(form.passwordRepeat())) return ResponseEntity.badRequest().build();"]) expect(by(`${open} people.save(new Member(form.email(), encoder.encode(form.password()))); return ResponseEntity.ok().build();`), open).toBe("none seen");
  });
  it("a password that is asked for in one branch, or after the work, protects nothing", () => {
    const by = (body: string) => auth(`@PutMapping("/me/{id}") public void put(@PathVariable long id, @RequestBody Form form) { Member m = people.byId(id); ${body} }`);
    const check = `if (!encoder.matches(form.password(), m.getHash())) ${NO}`;
    expect(by(`${check} people.save(m);`)).toBe("secret");
    expect(by(`if (form.email() != null) { ${check} m.setEmail(form.email()); } people.save(m);`)).toBe("none seen");
    expect(by(`people.save(m); ${check}`)).toBe("none seen");
  });
  it("a key of the app's own, in a parameter or the body; one that is only written down stops nobody", () => {
    const by = (head: string, body: string) => auth(`@PostMapping("/sync") public void go(${head}) { ${body} store.deleteAll(); }`, '@Value("${sync.key}") private String key;');
    expect(by("@RequestParam String sent", `if (!key.equals(sent)) ${NO}`)).toBe("secret");
    expect(by("@RequestParam String key", "if (!this.key.equals(key)) { log.warn(\"no\"); return; }")).toBe("secret");
    expect(by("@RequestBody Sync body", `if (!body.key().equals(System.getenv("SYNC_KEY"))) ${NO}`)).toBe("secret");
    expect(by("@RequestParam String sent", 'if (!key.equals(sent)) log.warn("no");')).toBe("none seen");
    // (a setting that is no secret, and a form that was filled in wrongly)
    expect(auth('@PostMapping("/crates") public ResponseEntity<Void> put(@RequestBody Crate p) { if (!region.equals(p.region())) return ResponseEntity.badRequest().build(); store.save(p); return ResponseEntity.ok().build(); }', '@Value("${shop.region}") private String region;')).toBe("none seen");
  });
  it("a signature counts where a wrong one is turned away", () => {
    const by = (body: string, more = "") => handed(desk(`@PostMapping("/webhooks/post") public ResponseEntity<String> post(@RequestBody String body, @RequestHeader("X-Post-Signature") String sig) { ${body} store.save(body); return ResponseEntity.ok("done"); }\n  ${more}`, '@Value("${post.secret}") private String secret;'))[0].front;
    const signed = expect.objectContaining({ signature: true });
    expect(by("if (!signer.verifySignature(body, sig)) return ResponseEntity.status(401).build();")).toEqual(signed);
    expect(by('if (!signer.verifySignature(body, sig)) return ResponseEntity.ok("ignored");')).toEqual(signed);
    expect(by('Event e; try { e = Webhook.constructEvent(body, sig, secret); } catch (SignatureVerificationException x) { return ResponseEntity.badRequest().body("no"); }')).toEqual(signed);
    expect(by("signer.verifySignature(body, sig);")).toBeNull();
    expect(by('boolean fine = signer.verifySignature(body, sig); if (!fine) log.warn("no");')).toBeNull();
    expect(by('try { Webhook.constructEvent(body, sig, secret); } catch (SignatureVerificationException x) { log.warn("no"); }')).toBeNull();
    expect(by("if (!verifySignature(body, sig)) return ResponseEntity.status(401).build();", "private boolean verifySignature(String body, String sig) { return true; }")).toBeNull();
  });
  it("a service that asks, for all it does or for one thing", () => {
    const P = '@PreAuthorize("isAuthenticated()")';
    const by = (one: string, two: string, more = "") => seen(rules(".anyRequest().permitAll()", "", {
      [`${J}Rights.java`]: "@Configuration\n@EnableMethodSecurity\npublic class Rights {}\n",
      [`${J}OrderController.java`]: ORDERS.replace("private final OrderRepository repository;", "private final OrderService service;\n  private final LogRepository log;").replace("repository.findAll()", "service.findAll()").replace("repository.deleteById(id);", `${more} service.deleteById(id);`),
      [`${J}OrderService.java`]: `@Service\npublic class OrderService {\n  private final OrderRepository repository;\n  ${one} public List<Order> findAll() { return repository.findAll(); }\n  ${two} public void deleteById(Long id) { repository.deleteById(id); }\n}\n`,
    }));
    expect(by(P, P)).toEqual(both("checked"));
    expect(by("", P)).toEqual(both("none seen", "checked"));
    expect(by(P, P, "log.save(id);")).toEqual(both("checked", "none seen"));
  });
  it("Kotlin: a handler that is one expression", () => {
    const by = (fun: string) => seen({ ...PLAIN, [`${K}Desk.kt`]: `@RestController\nclass Desk(private val store: Store) {\n  @GetMapping("/lists")\n  fun all(session: HttpSession)${fun}\n}\n` })["GET /lists"];
    expect(by(' = store.findAll(session.getAttribute("user") ?: throw ResponseStatusException(HttpStatus.UNAUTHORIZED))')).toBe("checked");
    expect(by(': Any = if (session.getAttribute("user") == null) ResponseEntity.status(401).build() else store.findAll()')).toBe("checked");
    expect(by(' = store.findAll(session.getAttribute("user") ?: 0)')).toBe("none seen");
    expect(by(" = store.find(1) ?: throw ResponseStatusException(HttpStatus.NOT_FOUND)")).toBe("none seen");
  });
  it("JAX-RS: what a method without a verb gives has ways in of its own", () => {
    const by = (above: string, on: string) => seen({ "pom.xml": "<project><dependencies><dependency><artifactId>quarkus-rest</artifactId></dependency></dependencies></project>", [`${J}Shelves.java`]: `@Path("/shelves")\npublic class Shelves {\n  ${above} @Path("/{id}/cups") public Cups cups(@PathParam("id") long id) { return new Cups(id); }\n}\n`, [`${J}Cups.java`]: `public class Cups {\n  @GET public Object all() { return repository.findAll(); }\n  @Path("/{cup}") ${on} @DELETE public void drop() { repository.deleteAll(); }\n}\n` });
    expect(by("", "@Authenticated")).toEqual({ "GET /shelves/:id/cups": "none seen", "DELETE /shelves/:id/cups/:cup": "checked" });
    expect(by("@Authenticated", "")).toEqual({ "GET /shelves/:id/cups": "none seen", "DELETE /shelves/:id/cups/:cup": "none seen" });
  });
  it("GraphQL is one way in, and asks where all it answers does", () => {
    const P = '@PreAuthorize("isAuthenticated()")';
    const by = (one: string, two: string) => seen(rules(".anyRequest().permitAll()", "", { [`${J}Rights.java`]: "@Configuration\n@EnableMethodSecurity\npublic class Rights {}\n", [`${J}OrderController.java`]: `@Controller\npublic class Asked {\n  ${one} @QueryMapping public Object cups() { return repository.findAll(); }\n  ${two} @MutationMapping public boolean drop(@Argument Long id) { repository.deleteById(id); return true; }\n}\n` }));
    expect(by(P, P)).toEqual({ "POST /graphql": "checked" });
    expect(by("", P)).toEqual({ "POST /graphql": "none seen" });
  });
  it("a package may be called demo or bench, and a folder of samples is still left out", () => {
    const c = (name: string) => `package ${name};\n@RestController\npublic class C {\n  @GetMapping("/cups") public Object cups() { return repository.findAll(); }\n}\n`;
    for (const name of ["com/example/demo", "org/bench/app"]) expect(seen({ ...PLAIN, [`src/main/java/${name}/C.java`]: c(name.replaceAll("/", ".")) }), name).toEqual({ "GET /cups": "none seen" });
    expect(seen({ ...PLAIN, "samples/one/src/main/java/shop/C.java": c("shop") })).toEqual({});
  });
  it("a server with a build of its own is listed in a folder called demo or samples too, and is not mixed with the one beside it", () => {
    const at = (folder: string, build: string, name: string) => ({ [`${folder}${build}`]: pom(), [`${folder}src/main/java/shop/${name}.java`]: `package shop;\n@RestController\npublic class ${name} {\n  @GetMapping("/${name.toLowerCase()}") public Object all() { return repository.findAll(); }\n}\n`, [`${folder}src/main/java/shop/App.java`]: `package shop;\n@SpringBootApplication\npublic class App {\n  public static void main(String[] a) { SpringApplication.run(App.class, a); }\n}\n` });
    for (const folder of ["demo/", "samples/one/"]) expect(seen(at(folder, "pom.xml", "Cups")), folder).toEqual({ "GET /cups": "none seen" });
    const gate = { "demo/src/main/java/shop/Rules.java": "package shop;\n@Configuration\n@EnableWebSecurity\npublic class Rules {\n  @Bean\n  public SecurityFilterChain chain(HttpSecurity http) throws Exception {\n    http.authorizeHttpRequests(a -> a.anyRequest().authenticated());\n    return http.build();\n  }\n}\n" };
    expect(seen({ ...at("server/", "pom.xml", "Plates"), ...at("demo/", "pom.xml", "Cups"), ...gate })).toEqual({ "GET /cups": "gate", "GET /plates": "none seen" });
  });
  it("many routes with a filter behind each one are read in good time", () => {
    const before = process.cpuUsage();
    seen({ ...PLAIN, [`${J}Routes.java`]: `@Configuration\nclass Routes {\n  @Bean RouterFunction<ServerResponse> all(Shelf shelf) {\n    return route(GET("/a"), shelf::all)\n${Array.from({ length: 8000 }, (_, i) => `.andRoute(GET("/a${i}"), shelf::a${i}).filter(f)`).join("\n")};\n  }\n}\n` });
    // (parts that give each other, and themselves)
    seen({ ...PLAIN, [`${J}Tree.java`]: `@Path("/tree")\npublic class Tree {\n${Array.from({ length: 3000 }, (_, i) => `@Path("/x${i}") public Tree x${i}() { return new Tree(); }\n@GET @Path("/g${i}") public Object g${i}() { return repository.findAll(); }`).join("\n")}\n}\n` });
    expect(process.cpuUsage(before).user / 1000).toBeLessThan(4_000);
  });
});
