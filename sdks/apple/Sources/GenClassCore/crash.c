// What happens when the app crashes: one signal handler, one file.
//
// The file is text, one thing per line:
//   GCC1                              the format
//   sig <number> <code> <address>     what the system said
//   ts <epoch milliseconds>
//   main <0|1>                        whether it was the main thread
//   exn <name>  /  why <reason>       an Objective-C exception nobody caught, when that is what ended it
//   info <image> <text>               what the Swift or C library wrote about it before it stopped
//   lr <image fields>                 the link register: the caller of a function that keeps no frame of its own
//   f <image fields>                  a frame, the innermost first
//   end                               the report is whole
// Image fields: address, load address, UUID, 1 for the app's own code, the image's name.
#include <errno.h>
#include <fcntl.h>
#include <pthread.h>
#include <signal.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <sys/time.h>
#include <sys/ucontext.h>
#include <time.h>
#include <TargetConditionals.h>
#include <unistd.h>

#include "internal.h"

static const int SIGNALS[] = {SIGABRT, SIGBUS, SIGFPE, SIGILL, SIGSEGV, SIGSYS, SIGTRAP};
#define NSIGNALS ((int)(sizeof SIGNALS / sizeof SIGNALS[0]))

static struct sigaction g_old[NSIGNALS];
static int g_fd = -1;
static _Atomic bool g_on;
static _Atomic(uintptr_t) g_crashing;
static pthread_t g_main;
static thread_t g_main_port;

static char g_exn_name[128];
static char g_exn_why[1024];
static uint64_t g_exn_frames[GCC_FRAMES_MAX];
static int g_exn_count;
static _Atomic bool g_exn;

static char g_buf[4096];
static size_t g_len;

// ---- reading and walking

bool gcc_peek(uint64_t from, void *to, size_t n) {
  vm_size_t got = 0;
  return vm_read_overwrite(mach_task_self(), (vm_address_t)from, n, (vm_address_t)to, &got) == KERN_SUCCESS && got == n;
}

/** A return address without the signature the system's own libraries put into its upper bits. */
uint64_t gcc_strip(uint64_t a) {
#if defined(__arm64__)
  register uint64_t x30 __asm__("x30") = a;
  __asm__ volatile("hint #7" : "+r"(x30));  // xpaclri; does nothing on a processor without signed pointers
  return x30;
#else
  return a;
#endif
}

int gcc_walk(uint64_t pc, uint64_t fp, uint64_t *out, int max) {
  int n = 0;
  if (n < max && pc) out[n++] = gcc_strip(pc);
  uint64_t last = 0;
  while (n < max && fp) {
    fp &= ~(1ull << 60);  // Swift marks an async function's frame there
    if (fp & 7 || fp <= last) break;
    uint64_t pair[2];
    if (!gcc_peek(fp, pair, sizeof pair)) break;
    uint64_t ret = gcc_strip(pair[1]);
    if (ret < 0x1000) break;
    out[n++] = ret;
    last = fp;
    fp = pair[0];
  }
  return n;
}

// ---- writing without stdio

static void flush_buf(void) {
  size_t at = 0;
  while (at < g_len) {
    ssize_t w = write(g_fd, g_buf + at, g_len - at);
    if (w > 0) at += (size_t)w;
    else if (errno != EINTR) break;
  }
  g_len = 0;
}
static void put_c(char c) {
  if (g_len == sizeof g_buf) flush_buf();
  g_buf[g_len++] = c;
}
static void put(const char *s) {
  while (*s) put_c(*s++);
}
/** Text from outside: on one line, so it cannot look like a line of the file. */
static void put_text(const char *s) {
  for (; *s; s++) put_c(*s == '\n' || *s == '\r' ? ' ' : *s);
}
static void put_u(uint64_t v) {
  char t[24];
  int n = 0;
  do t[n++] = (char)('0' + v % 10);
  while (v /= 10);
  while (n) put_c(t[--n]);
}
static void put_x(uint64_t v) {
  for (int s = 60; s >= 0; s -= 4) put_c("0123456789abcdef"[(v >> s) & 15]);
}
static void put_frame(const char *what, uint64_t a) {
  const gcc_image *im = gcc_image_find(a);
  put(what);
  put_x(a);
  put_c(' ');
  put_x(im ? im->base : 0);
  put_c(' ');
  for (int i = 0; i < 16; i++) {
    uint8_t b = im ? im->uuid[i] : 0;
    put_c("0123456789abcdef"[b >> 4]);
    put_c("0123456789abcdef"[b & 15]);
  }
  put(im && im->app ? " 1 " : " 0 ");
  put(im ? im->name : "?");
  put_c('\n');
}

/** What libswiftCore, libc or another library wrote for the crash report ("Fatal error: ..."), in Apple's own format. */
static void put_infos(void) {
  const gcc_image *ims;
  uint32_t n = gcc_images(&ims);
  static char text[600];
  int kept = 0;
  for (uint32_t i = 0; i < n && kept < 6; i++) {
    if (!ims[i].crash_info) continue;
    uint64_t f[5];  // version, message, signature, backtrace, message2
    if (!gcc_peek(ims[i].crash_info, f, 24) || f[0] < 1 || f[0] > 16) continue;
    if (f[0] < 2 || !gcc_peek(ims[i].crash_info, f, sizeof f)) f[4] = 0;
    for (int k = 1; k <= 4; k += 3) {
      if (!f[k]) continue;
      size_t got = 0;
      // in steps, so a text that ends just before memory that is not mapped is still read
      while (got < sizeof text - 1) {
        size_t step = 64 - ((f[k] + got) & 63);
        if (step > sizeof text - 1 - got) step = sizeof text - 1 - got;
        if (!gcc_peek(f[k] + got, text + got, step)) break;
        if (memchr(text + got, 0, step)) {
          got += step;
          break;
        }
        got += step;
      }
      text[got] = 0;
      if (!text[0]) continue;
      put("info ");
      put(ims[i].name);
      put_c(' ');
      put_text(text);
      put_c('\n');
      kept++;
    }
  }
}

static void restore(void) {
  for (int i = 0; i < NSIGNALS; i++) sigaction(SIGNALS[i], &g_old[i], NULL);
}

/** Whether an instruction caused the signal, rather than somebody sending it. */
static bool fault(const ucontext_t *uc, const siginfo_t *si) {
#if defined(__arm64__)
  (void)si;
  uint32_t why = uc && uc->uc_mcontext ? uc->uc_mcontext->__es.__esr >> 26 : 0;
  return why != 0 && why != 0x15;  // 0x15 is a system call: the thread was in the kernel, not at a bad instruction
#else
  (void)uc;
  return si && si->si_code > 0 && si->si_code < 0x10000;
#endif
}

static void on_signal(int sig, siginfo_t *si, void *ctx) {
  int saved = errno;
  uintptr_t me = (uintptr_t)pthread_self(), none = 0;
  if (!atomic_compare_exchange_strong(&g_crashing, &none, me)) {
    if (none == me) {
      // the handler itself failed: what is written so far stays, and the crash goes on as it would have
      restore();
      return;
    }
    // another thread crashed first; it ends the process when its report is written
    for (int i = 0; i < 50; i++) usleep(100000);
    return;
  }
  const ucontext_t *uc = ctx;
  uint64_t pc = 0, lr = 0, fp = 0;
  if (uc && uc->uc_mcontext) {
#if defined(__arm64__)
    pc = __darwin_arm_thread_state64_get_pc(uc->uc_mcontext->__ss);
    lr = __darwin_arm_thread_state64_get_lr(uc->uc_mcontext->__ss);
    fp = __darwin_arm_thread_state64_get_fp(uc->uc_mcontext->__ss);
#elif defined(__x86_64__)
    pc = uc->uc_mcontext->__ss.__rip;
    fp = uc->uc_mcontext->__ss.__rbp;
#endif
  }
  struct timespec now;
  clock_gettime(CLOCK_REALTIME, &now);
  g_len = 0;
  put("GCC1\nsig ");
  put_u((uint64_t)sig);
  put_c(' ');
  put_u((uint64_t)(uint32_t)(si ? si->si_code : 0));
  put_c(' ');
  put_x((uint64_t)(si ? si->si_addr : 0));
  put("\nts ");
  put_u((uint64_t)now.tv_sec * 1000 + (uint64_t)now.tv_nsec / 1000000);
  put("\nmain ");
  put_u(pthread_equal(pthread_self(), g_main) ? 1 : 0);
  put_c('\n');
  bool exn = sig == SIGABRT && atomic_load(&g_exn);
  if (exn) {
    put("exn ");
    put_text(g_exn_name);
    put("\nwhy ");
    put_text(g_exn_why);
    put_c('\n');
  }
  put_infos();
  if (exn && g_exn_count) {
    for (int i = 0; i < g_exn_count; i++) put_frame("f ", g_exn_frames[i]);
  } else {
    static uint64_t frames[GCC_FRAMES_MAX];
    int n = gcc_walk(pc, fp, frames, GCC_FRAMES_MAX);
    if (lr) put_frame("lr ", gcc_strip(lr));
    for (int i = 0; i < n; i++) put_frame("f ", frames[i]);
  }
  put("end\n");
  flush_buf();
  restore();
  errno = saved;
  // A fault happens again when this returns, now with the old handler. A signal somebody sent does not: send it again.
  if (sig == SIGABRT || !fault(uc, si)) pthread_kill(pthread_self(), sig);
}

bool gcc_crash_install(const char *path) {
  if (atomic_load(&g_on)) return true;
  g_fd = open(path, O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  if (g_fd < 0) return false;
  if (!g_main) g_main = pthread_main_np() ? pthread_self() : 0;
#if !TARGET_OS_TV
  // a stack of its own, so that running out of stack can be reported (the calling thread's; others have none, and an
  // Apple TV does not let an app ask for one)
  stack_t have;
  if (sigaltstack(NULL, &have) == 0 && (have.ss_flags & SS_DISABLE)) {
    stack_t ss = {.ss_size = 128 * 1024, .ss_flags = 0};
    ss.ss_sp = malloc(ss.ss_size);
    if (ss.ss_sp) sigaltstack(&ss, NULL);
  }
#endif
  struct sigaction sa;
  memset(&sa, 0, sizeof sa);
  sa.sa_sigaction = on_signal;
  sa.sa_flags = SA_SIGINFO | SA_ONSTACK;
  sigemptyset(&sa.sa_mask);
  atomic_store(&g_crashing, 0);
  for (int i = 0; i < NSIGNALS; i++) sigaction(SIGNALS[i], &sa, &g_old[i]);
  atomic_store(&g_on, true);
  return true;
}

void gcc_crash_uninstall(void) {
  if (!atomic_exchange(&g_on, false)) return;
  // only where the handler is still ours: one that was put on top keeps its place
  for (int i = 0; i < NSIGNALS; i++) {
    struct sigaction now;
    if (sigaction(SIGNALS[i], NULL, &now) == 0 && now.sa_sigaction == on_signal) sigaction(SIGNALS[i], &g_old[i], NULL);
  }
}

void gcc_crash_exception(const char *name, const char *reason, const uint64_t *frames, int count) {
  strlcpy(g_exn_name, name ? name : "", sizeof g_exn_name);
  strlcpy(g_exn_why, reason ? reason : "", sizeof g_exn_why);
  g_exn_count = count < 0 ? 0 : count > GCC_FRAMES_MAX ? GCC_FRAMES_MAX : count;
  for (int i = 0; i < g_exn_count; i++) g_exn_frames[i] = gcc_strip(frames[i]);
  atomic_store(&g_exn, true);
}

// ---- the main thread while it hangs

void gcc_main_set(void) {
  g_main = pthread_self();
  g_main_port = pthread_mach_thread_np(g_main);
}

int gcc_main_frames(uint64_t *out, int max) {
#if TARGET_OS_TV && !TARGET_OS_SIMULATOR
  return 0;
#endif
  if (!g_main_port || pthread_mach_thread_np(pthread_self()) == g_main_port) return 0;
  // between suspend and resume nothing may take a lock the main thread could hold: only mach calls and this stack
  if (thread_suspend(g_main_port) != KERN_SUCCESS) return 0;
  int n = 0;
#if defined(__arm64__)
  arm_thread_state64_t st;
  mach_msg_type_number_t count = ARM_THREAD_STATE64_COUNT;
  if (thread_get_state(g_main_port, ARM_THREAD_STATE64, (thread_state_t)&st, &count) == KERN_SUCCESS)
    n = gcc_walk(__darwin_arm_thread_state64_get_pc(st), __darwin_arm_thread_state64_get_fp(st), out, max);
#elif defined(__x86_64__)
  x86_thread_state64_t st;
  mach_msg_type_number_t count = x86_THREAD_STATE64_COUNT;
  if (thread_get_state(g_main_port, x86_THREAD_STATE64, (thread_state_t)&st, &count) == KERN_SUCCESS)
    n = gcc_walk(st.__rip, st.__rbp, out, max);
#endif
  thread_resume(g_main_port);
  return n;
}

static _Atomic uint64_t g_busy;
void gcc_busy_set(uint64_t since) { atomic_store_explicit(&g_busy, since, memory_order_relaxed); }
uint64_t gcc_busy_get(void) { return atomic_load_explicit(&g_busy, memory_order_relaxed); }
uint64_t gcc_awake(void) { return clock_gettime_nsec_np(CLOCK_UPTIME_RAW); }

__attribute__((noinline)) int gcc_here(uint64_t *out, int max) {
  return gcc_walk(0, (uint64_t)__builtin_frame_address(0), out, max);
}
