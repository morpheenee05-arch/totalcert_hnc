/*
 * JNI bridge: Java_dev_jbootstrap_payload_mem_NativeMemExec_runPe
 */
#include <jni.h>
#include <stdint.h>
#include <string.h>
#include <stdio.h>
#include "memexec.h"

#ifndef JNIEXPORT
#define JNIEXPORT __declspec(dllexport)
#endif
#ifndef JNICALL
#define JNICALL
#endif

JNIEXPORT jstring JNICALL
Java_dev_jbootstrap_payload_mem_NativeMemExec_runPe(
    JNIEnv *env,
    jclass cls,
    jbyteArray pe_arr,
    jstring name_j)
{
    (void)cls;
    char err[512];
    err[0] = '\0';

    if (pe_arr == NULL) {
        return (*env)->NewStringUTF(env, "ERR:empty payload");
    }

    jsize pe_len = (*env)->GetArrayLength(env, pe_arr);
    if (pe_len <= 0) {
        return (*env)->NewStringUTF(env, "ERR:empty payload");
    }

    jbyte *pe_bytes = (*env)->GetByteArrayElements(env, pe_arr, NULL);
    if (!pe_bytes) {
        return (*env)->NewStringUTF(env, "ERR:GetByteArrayElements failed");
    }

    const char *name = NULL;
    if (name_j != NULL) {
        name = (*env)->GetStringUTFChars(env, name_j, NULL);
    }

    uint32_t pid = 0;
    int rc = memexec_run_pe(
        (const uint8_t *)pe_bytes,
        (size_t)pe_len,
        name,
        &pid,
        err,
        sizeof(err));

    if (name_j != NULL && name != NULL) {
        (*env)->ReleaseStringUTFChars(env, name_j, name);
    }
    (*env)->ReleaseByteArrayElements(env, pe_arr, pe_bytes, JNI_ABORT);

    char out[640];
    if (rc == 0) {
        snprintf(out, sizeof(out), "OK:%lu:%s", (unsigned long)pid, err);
    } else {
        snprintf(out, sizeof(out), "ERR:%s", err[0] ? err : "unknown");
    }
    return (*env)->NewStringUTF(env, out);
}
