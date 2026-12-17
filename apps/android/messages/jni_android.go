package main

/*
#include <jni.h>
#include <stdlib.h>

static void readInput(JNIEnv *env, jbyteArray input, void *bytes, int len) {
    (*env)->GetByteArrayRegion(env, input, 0, len, bytes);
}
static int length(JNIEnv *env, jbyteArray input) {
    return (*env)->GetArrayLength(env, input);
}
static jbyteArray output(JNIEnv *env, void *bytes, int len) {
    jbyteArray result = (*env)->NewByteArray(env, len);
    if (result) (*env)->SetByteArrayRegion(env, result, 0, len, bytes);
    return result;
}
*/
import "C"
import "unsafe"

// Use UTF-8 bytes in both directions. JNI modified UTF-8 strings would corrupt emoji.
//
//export Java_os_josh_phone_MessagesNative_call
func Java_os_josh_phone_MessagesNative_call(env *C.JNIEnv, self C.jobject, data C.jbyteArray) C.jbyteArray {
	size := C.length(env, data)
	input := make([]byte, size)
	if size > 0 {
		C.readInput(env, data, unsafe.Pointer(&input[0]), size)
	}
	response := call(input)
	return C.output(env, unsafe.Pointer(&response[0]), C.int(len(response)))
}
