// The part of GenClass for Apple platforms that must be C: what runs while the app is crashing, the list of loaded
// images, a look at the main thread while it hangs, and gzip.
//
// Invariants:
// - Everything reached from the signal handler is async-signal-safe: no malloc, no lock, no Objective-C, no Swift, no
//   stdio. It writes with write(2) to a file opened at start, from memory set aside at start. Memory it does not own is
//   read with vm_read_overwrite, which fails instead of crashing again.
// - A crash stays the crash it was: the handlers that were in place before are put back and the signal is delivered
//   again, so Apple's own report, a debugger and any other handler see what they would have seen.
// - What the app was doing (its state and the last things that happened) lives in a file mapped into memory, so it is
//   still there after the process is gone, and nothing about it has to be written while crashing.
#ifndef GENCLASS_CORE_H
#define GENCLASS_CORE_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#define GCC_FRAMES_MAX 100
#define GCC_CRUMBS_MAX 30
#define GCC_LABEL_MAX 120

// ---- the run: one mapped file per process

typedef struct {
  uint64_t ts;  // epoch milliseconds
  uint32_t ms;  // how long it took; UINT32_MAX when it has no duration
  uint16_t status;
  uint8_t kind;  // gcc_kind
  uint8_t pad;
  char label[GCC_LABEL_MAX];
} gcc_crumb;

enum { GCC_NAV = 1, GCC_CLICK, GCC_INPUT, GCC_REQUEST, GCC_LOG, GCC_ERROR, GCC_OTHER };

typedef struct {
  uint32_t magic;
  uint32_t version;
  uint64_t started;     // epoch milliseconds
  uint64_t boot;        // when the machine started, epoch seconds
  uint64_t beat;        // the last time the app was known to run, epoch milliseconds
  uint64_t mem_warned;  // the last memory warning, epoch milliseconds
  char sid[40];
  char release[96];
  char environment[32];
  char os[32];
  char screen[GCC_LABEL_MAX];
  uint32_t active;    // on screen
  uint32_t ended;     // ended in order
  uint32_t debugger;  // a debugger was attached at start
  uint32_t errored;   // an error was reported in this session
  uint32_t crumb_next;
  uint32_t visited;   // it was on screen, or has none and was started by somebody
  gcc_crumb crumbs[GCC_CRUMBS_MAX];
} gcc_run;

/** Maps the run's file (made when it is missing) and clears it. NULL when that is not possible. */
gcc_run *gcc_run_open(const char *path);
/** Reads a finished run's file into `out`. False when it is not one. */
bool gcc_run_read(const char *path, gcc_run *out);
void gcc_run_crumb(gcc_run *run, uint8_t kind, const char *label, uint16_t status, uint32_t ms, uint64_t ts);
const gcc_crumb *gcc_run_crumb_at(const gcc_run *run, uint32_t i);
void gcc_copy(char *dst, size_t cap, const char *src);
const char *gcc_run_sid(const gcc_run *run);
const char *gcc_run_release(const gcc_run *run);
const char *gcc_run_environment(const gcc_run *run);
const char *gcc_run_os(const gcc_run *run);
const char *gcc_run_screen(const gcc_run *run);
const char *gcc_crumb_label(const gcc_crumb *crumb);
void gcc_run_set_sid(gcc_run *run, const char *sid);
void gcc_run_set_release(gcc_run *run, const char *release);
void gcc_run_set_environment(gcc_run *run, const char *environment);
void gcc_run_set_os(gcc_run *run, const char *os);
void gcc_run_set_screen(gcc_run *run, const char *screen);

/** Opens `path` and takes its lock; -1 when another process holds it. The lock goes with the process. */
int gcc_lock(const char *path);
void gcc_unlock(int fd);

// ---- images

typedef struct {
  uint64_t base;       // where it is loaded
  uint64_t size;       // of __TEXT
  uint64_t crash_info; // its __crash_info section, 0 when it has none
  uint8_t uuid[16];
  bool app;            // the app's own code (inside its bundle)
  char name[80];
} gcc_image;

/** Records the app's own image now and every other one on a background thread, and those loaded later. */
void gcc_images_start(void);
/** The image an address is in; false when it is in none that is recorded. */
bool gcc_image_at(uint64_t address, gcc_image *out);
/** The start of the function an address is in, from the image's own table; 0 when it cannot be told. */
uint64_t gcc_function_start(uint64_t base, uint64_t address);
/** Whether the image still holds the names of its own functions (a debug build). */
bool gcc_has_names(uint64_t base);

// ---- crashes

/** Installs the handlers; `path` is opened now and written when the app crashes. False when it cannot be opened. */
bool gcc_crash_install(const char *path);
void gcc_crash_uninstall(void);
/** An Objective-C exception nobody caught, kept for the abort that follows it. */
void gcc_crash_exception(const char *name, const char *reason, const uint64_t *frames, int count);

// ---- the main thread while it hangs

/** Watches the calling (main) thread. */
void gcc_main_set(void);
/** The main thread's frames, the innermost first; stops it for the moment it takes. 0 when it cannot. */
int gcc_main_frames(uint64_t *out, int max);

/** When the main thread began what it is doing now, in nanoseconds of awake time; 0 while it waits for something to do. */
void gcc_busy_set(uint64_t since);
uint64_t gcc_busy_get(void);
/** Nanoseconds this machine has been awake. */
uint64_t gcc_awake(void);

// ---- the rest

/** The frames of the calling thread, the caller of this function first. */
int gcc_here(uint64_t *out, int max);
/** Where the build with this UUID is loaded in this process; 0 when it is not. */
uint64_t gcc_base_of(const uint8_t *uuid);

bool gcc_debugged(void);
uint64_t gcc_boot_time(void);
/** When this process started, epoch milliseconds; 0 when it cannot be told. */
uint64_t gcc_process_start(void);
/** gzip of `in`; NULL when it fails. The caller frees it. */
uint8_t *gcc_gzip(const uint8_t *in, size_t n, size_t *out_n);
/** The memory this process uses, in bytes. */
uint64_t gcc_footprint(void);

#endif
