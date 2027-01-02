// The images loaded into the process: where each one is, which build it is (its UUID) and whether it is the app's own.
// Written by one thread at a time, read by the crash handler without a lock: an entry is complete before the count that
// makes it visible goes up, and entries are never changed or removed (an image that is unloaded stays listed).
#include <dispatch/dispatch.h>
#include <dlfcn.h>
#include <mach-o/dyld.h>
#include <mach-o/getsect.h>
#include <mach-o/loader.h>
#include <stdatomic.h>
#include <stdlib.h>
#include <string.h>
#include <sys/param.h>

#include "genclass_core.h"
#include "internal.h"

#define IMAGES_MAX 3000

static gcc_image g_images[IMAGES_MAX];
static _Atomic uint32_t g_count;
static _Atomic bool g_started;
static char g_root[MAXPATHLEN];
static dispatch_queue_t g_queue;

static const struct load_command *next(const struct load_command *c) {
  return (const struct load_command *)((const char *)c + c->cmdsize);
}

static const char *last_part(const char *path) {
  const char *s = strrchr(path, '/');
  return s ? s + 1 : path;
}

static void add(const struct mach_header *mh, const char *path) {
  if (!mh || mh->magic != MH_MAGIC_64) return;
  uint32_t n = atomic_load_explicit(&g_count, memory_order_relaxed);
  if (n >= IMAGES_MAX) return;
  for (uint32_t i = 0; i < n; i++)
    if (g_images[i].base == (uint64_t)mh) return;
  gcc_image *im = &g_images[n];
  memset(im, 0, sizeof *im);
  im->base = (uint64_t)mh;
  const struct mach_header_64 *h = (const struct mach_header_64 *)mh;
  const struct load_command *c = (const struct load_command *)(h + 1);
  for (uint32_t i = 0; i < h->ncmds; i++, c = next(c)) {
    if (c->cmd == LC_UUID) memcpy(im->uuid, ((const struct uuid_command *)c)->uuid, 16);
    if (c->cmd == LC_SEGMENT_64 && strcmp(((const struct segment_command_64 *)c)->segname, "__TEXT") == 0) im->size = ((const struct segment_command_64 *)c)->vmsize;
  }
  static const char *segs[] = {"__DATA", "__DATA_DIRTY", "__AUTH", "__DATA_CONST"};
  for (int i = 0; i < 4 && !im->crash_info; i++) {
    unsigned long size = 0;
    uint8_t *p = getsectiondata(h, segs[i], "__crash_info", &size);
    if (p && size >= 24) im->crash_info = (uint64_t)p;
  }
  if (path) {
    strlcpy(im->name, last_part(path), sizeof im->name);
    im->app = mh->filetype == MH_EXECUTE || (g_root[0] && strncmp(path, g_root, strlen(g_root)) == 0);
  }
  atomic_store_explicit(&g_count, n + 1, memory_order_release);
}

static void added(const struct mach_header *mh, intptr_t slide) {
  (void)slide;
  Dl_info info;
  const char *path = dladdr(mh, &info) ? info.dli_fname : NULL;
  dispatch_async(g_queue, ^{
    add(mh, path);
  });
}

/** The folder that holds the app: its bundle, or nothing for a bare program (then only the program itself counts). */
static void find_root(void) {
  char path[MAXPATHLEN];
  uint32_t size = sizeof path;
  if (_NSGetExecutablePath(path, &size) != 0) return;
  char real[MAXPATHLEN];
  if (!realpath(path, real)) return;
  char *app = strstr(real, ".app/");
  char *ext = strstr(real, ".appex/");
  char *at = ext ? ext + 7 : app ? app + 5 : NULL;
  if (!at) return;
  *at = 0;
  strlcpy(g_root, real, sizeof g_root);
}

void gcc_images_start(void) {
  if (atomic_exchange(&g_started, true)) return;
  g_queue = dispatch_queue_create("dev.genclass.images", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL, QOS_CLASS_UTILITY, 0));
  find_root();
  for (uint32_t i = 0; i < _dyld_image_count(); i++) {
    const struct mach_header *mh = _dyld_get_image_header(i);
    if (mh && mh->filetype == MH_EXECUTE) {
      add(mh, _dyld_get_image_name(i));
      break;
    }
  }
  dispatch_async(g_queue, ^{
    // dyld calls back at once for every image that is there, then for each one loaded later
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_UTILITY, 0), ^{
      _dyld_register_func_for_add_image(added);
    });
  });
}

const gcc_image *gcc_image_find(uint64_t a) {
  uint32_t n = atomic_load_explicit(&g_count, memory_order_acquire);
  for (uint32_t i = 0; i < n; i++)
    if (a >= g_images[i].base && a < g_images[i].base + g_images[i].size) return &g_images[i];
  return NULL;
}

uint32_t gcc_images(const gcc_image **out) {
  *out = g_images;
  return atomic_load_explicit(&g_count, memory_order_acquire);
}

bool gcc_image_at(uint64_t address, gcc_image *out) {
  const gcc_image *im = gcc_image_find(address);
  if (!im) return false;
  *out = *im;
  return true;
}

static uint64_t uleb(const uint8_t **p, const uint8_t *end) {
  uint64_t v = 0;
  for (int shift = 0; *p < end && shift < 63; shift += 7) {
    uint8_t b = *(*p)++;
    v |= (uint64_t)(b & 0x7f) << shift;
    if (!(b & 0x80)) break;
  }
  return v;
}

/** Where __LINKEDIT's file offsets are in memory. */
static const uint8_t *linkedit(const struct mach_header_64 *h) {
  uint64_t text = 0, vm = 0, off = 0;
  bool found = false;
  const struct load_command *c = (const struct load_command *)(h + 1);
  for (uint32_t i = 0; i < h->ncmds; i++, c = next(c)) {
    if (c->cmd != LC_SEGMENT_64) continue;
    const struct segment_command_64 *s = (const struct segment_command_64 *)c;
    if (strcmp(s->segname, "__TEXT") == 0) text = s->vmaddr;
    if (strcmp(s->segname, "__LINKEDIT") == 0) vm = s->vmaddr, off = s->fileoff, found = true;
  }
  return found ? (const uint8_t *)h + (vm - text) - off : NULL;
}

uint64_t gcc_function_start(uint64_t base, uint64_t address) {
  const struct mach_header_64 *h = (const struct mach_header_64 *)base;
  if (!h || h->magic != MH_MAGIC_64 || address < base) return 0;
  const uint8_t *le = linkedit(h);
  const struct load_command *c = (const struct load_command *)(h + 1);
  for (uint32_t i = 0; le && i < h->ncmds; i++, c = next(c)) {
    if (c->cmd != LC_FUNCTION_STARTS) continue;
    const struct linkedit_data_command *d = (const struct linkedit_data_command *)c;
    const uint8_t *p = le + d->dataoff, *end = p + d->datasize;
    uint64_t at = base, last = 0;
    while (p < end) {
      uint64_t delta = uleb(&p, end);
      if (!delta) break;
      at += delta;
      if (at > address) break;
      last = at;
    }
    return last;
  }
  return 0;
}

bool gcc_has_names(uint64_t base) {
  const struct mach_header_64 *h = (const struct mach_header_64 *)base;
  if (!h || h->magic != MH_MAGIC_64) return false;
  const struct load_command *c = (const struct load_command *)(h + 1);
  for (uint32_t i = 0; i < h->ncmds; i++, c = next(c))
    if (c->cmd == LC_DYSYMTAB) return ((const struct dysymtab_command *)c)->nlocalsym > 100;
  return false;
}

uint64_t gcc_base_of(const uint8_t *uuid) {
  for (uint32_t i = 0; i < _dyld_image_count(); i++) {
    const struct mach_header_64 *h = (const struct mach_header_64 *)_dyld_get_image_header(i);
    if (!h || h->magic != MH_MAGIC_64) continue;
    const struct load_command *c = (const struct load_command *)(h + 1);
    for (uint32_t k = 0; k < h->ncmds; k++, c = next(c))
      if (c->cmd == LC_UUID) {
        if (memcmp(((const struct uuid_command *)c)->uuid, uuid, 16) == 0) return (uint64_t)h;
        break;
      }
  }
  return 0;
}
