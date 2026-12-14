#ifndef MEMEXEC_H
#define MEMEXEC_H

#include <stdint.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifdef MEMEXEC_EXPORTS
#define MEMEXEC_API __declspec(dllexport)
#else
#define MEMEXEC_API
#endif

/**
 * Ghostly Hollowing: run a PE from a memory buffer without leaving the EXE on disk.
 *
 * @param pe       raw PE bytes
 * @param pe_len   size of pe
 * @param name     display name (may be NULL)
 * @param out_pid  optional; set on success
 * @param err      error buffer
 * @param err_len  size of err
 * @return 0 on success, non-zero on failure
 */
MEMEXEC_API int memexec_run_pe(
    const uint8_t *pe,
    size_t pe_len,
    const char *name,
    uint32_t *out_pid,
    char *err,
    size_t err_len);

#ifdef __cplusplus
}
#endif

#endif /* MEMEXEC_H */
