#ifndef GENCLASS_INTERNAL_H
#define GENCLASS_INTERNAL_H
#include <mach/mach.h>

#include "genclass_core.h"

const gcc_image *gcc_image_find(uint64_t address);
uint32_t gcc_images(const gcc_image **out);
/** Follows frame pointers from `pc`, `lr` and `fp`; every read is checked. `lr` is kept apart: see crash.c. */
int gcc_walk(uint64_t pc, uint64_t fp, uint64_t *out, int max);
uint64_t gcc_strip(uint64_t address);
bool gcc_peek(uint64_t from, void *to, size_t n);
#endif
