// The run's file, and small things the system only tells in C.
#include <fcntl.h>
#include <mach/mach.h>
#include <os/lock.h>
#include <stdlib.h>
#include <string.h>
#include <sys/file.h>
#include <sys/mman.h>
#include <sys/stat.h>
#include <sys/sysctl.h>
#include <unistd.h>
#include <zlib.h>

#include "genclass_core.h"

#define MAGIC 0x47434352u  // "GCCR"
#define VERSION 1u

static os_unfair_lock g_lock = OS_UNFAIR_LOCK_INIT;

void gcc_copy(char *dst, size_t cap, const char *src) {
  if (cap) strlcpy(dst, src ? src : "", cap);
}

gcc_run *gcc_run_open(const char *path) {
  int fd = open(path, O_RDWR | O_CREAT | O_TRUNC | O_CLOEXEC, 0600);
  if (fd < 0) return NULL;
  void *p = MAP_FAILED;
  // written, not only made longer: room on the disk is asked for here, where a full one is an answer and not a signal
  static const gcc_run nothing;
  if (write(fd, &nothing, sizeof nothing) == (ssize_t)sizeof nothing) p = mmap(NULL, sizeof(gcc_run), PROT_READ | PROT_WRITE, MAP_SHARED, fd, 0);
  close(fd);
  if (p == MAP_FAILED) return NULL;
  gcc_run *r = p;
  r->version = VERSION;
  r->magic = MAGIC;
  return r;
}

static void end(char *s, size_t cap) { s[cap - 1] = 0; }

bool gcc_run_read(const char *path, gcc_run *out) {
  int fd = open(path, O_RDONLY | O_CLOEXEC);
  if (fd < 0) return false;
  ssize_t n = read(fd, out, sizeof *out);
  close(fd);
  if (n != (ssize_t)sizeof *out || out->magic != MAGIC || out->version != VERSION) return false;
  end(out->sid, sizeof out->sid);
  end(out->release, sizeof out->release);
  end(out->environment, sizeof out->environment);
  end(out->os, sizeof out->os);
  end(out->screen, sizeof out->screen);
  for (int i = 0; i < GCC_CRUMBS_MAX; i++) end(out->crumbs[i].label, GCC_LABEL_MAX);
  return true;
}

void gcc_run_crumb(gcc_run *run, uint8_t kind, const char *label, uint16_t status, uint32_t ms, uint64_t ts) {
  if (!run) return;
  os_unfair_lock_lock(&g_lock);
  gcc_crumb *c = &run->crumbs[run->crumb_next % GCC_CRUMBS_MAX];
  c->kind = 0;  // not one while it is being written
  c->ts = ts;
  c->ms = ms;
  c->status = status;
  strlcpy(c->label, label ? label : "", GCC_LABEL_MAX);
  c->kind = kind;
  run->crumb_next++;
  os_unfair_lock_unlock(&g_lock);
}

const gcc_crumb *gcc_run_crumb_at(const gcc_run *run, uint32_t i) {
  uint32_t n = run->crumb_next < GCC_CRUMBS_MAX ? run->crumb_next : GCC_CRUMBS_MAX;
  if (i >= n) return NULL;
  const gcc_crumb *c = &run->crumbs[(run->crumb_next - n + i) % GCC_CRUMBS_MAX];
  return c->kind ? c : NULL;
}

const char *gcc_run_sid(const gcc_run *r) { return r->sid; }
const char *gcc_run_release(const gcc_run *r) { return r->release; }
const char *gcc_run_environment(const gcc_run *r) { return r->environment; }
const char *gcc_run_os(const gcc_run *r) { return r->os; }
const char *gcc_run_screen(const gcc_run *r) { return r->screen; }
const char *gcc_crumb_label(const gcc_crumb *c) { return c->label; }
void gcc_run_set_sid(gcc_run *r, const char *v) { gcc_copy(r->sid, sizeof r->sid, v); }
void gcc_run_set_release(gcc_run *r, const char *v) { gcc_copy(r->release, sizeof r->release, v); }
void gcc_run_set_environment(gcc_run *r, const char *v) { gcc_copy(r->environment, sizeof r->environment, v); }
void gcc_run_set_os(gcc_run *r, const char *v) { gcc_copy(r->os, sizeof r->os, v); }
void gcc_run_set_screen(gcc_run *r, const char *v) { gcc_copy(r->screen, sizeof r->screen, v); }

int gcc_lock(const char *path) {
  int fd = open(path, O_RDWR | O_CREAT | O_CLOEXEC, 0600);
  if (fd < 0) return -1;
  if (flock(fd, LOCK_EX | LOCK_NB) != 0) {
    close(fd);
    return -1;
  }
  return fd;
}

void gcc_unlock(int fd) {
  if (fd >= 0) close(fd);
}

static bool kinfo(struct kinfo_proc *out) {
  int mib[] = {CTL_KERN, KERN_PROC, KERN_PROC_PID, getpid()};
  size_t size = sizeof *out;
  memset(out, 0, sizeof *out);
  return sysctl(mib, 4, out, &size, NULL, 0) == 0 && size > 0;
}

bool gcc_debugged(void) {
  struct kinfo_proc k;
  return kinfo(&k) && (k.kp_proc.p_flag & P_TRACED) != 0;
}

uint64_t gcc_process_start(void) {
  struct kinfo_proc k;
  if (!kinfo(&k)) return 0;
  struct timeval t = k.kp_proc.p_starttime;
  return (uint64_t)t.tv_sec * 1000 + (uint64_t)t.tv_usec / 1000;
}

uint64_t gcc_boot_time(void) {
  struct timeval t = {0};
  size_t size = sizeof t;
  int mib[] = {CTL_KERN, KERN_BOOTTIME};
  return sysctl(mib, 2, &t, &size, NULL, 0) == 0 ? (uint64_t)t.tv_sec : 0;
}

uint64_t gcc_footprint(void) {
  task_vm_info_data_t info;
  mach_msg_type_number_t count = TASK_VM_INFO_COUNT;
  return task_info(mach_task_self(), TASK_VM_INFO, (task_info_t)&info, &count) == KERN_SUCCESS ? info.phys_footprint : 0;
}

uint8_t *gcc_gzip(const uint8_t *in, size_t n, size_t *out_n) {
  z_stream z;
  memset(&z, 0, sizeof z);
  if (n > UINT32_MAX || deflateInit2(&z, 6, Z_DEFLATED, 15 + 16, 8, Z_DEFAULT_STRATEGY) != Z_OK) return NULL;
  size_t cap = deflateBound(&z, n);
  uint8_t *out = malloc(cap);
  if (out) {
    z.next_in = (Bytef *)in;
    z.avail_in = (uInt)n;
    z.next_out = out;
    z.avail_out = (uInt)cap;
    if (deflate(&z, Z_FINISH) != Z_STREAM_END) {
      free(out);
      out = NULL;
    }
    *out_n = z.total_out;
  }
  deflateEnd(&z);
  return out;
}
