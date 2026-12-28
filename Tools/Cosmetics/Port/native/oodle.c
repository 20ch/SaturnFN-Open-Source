// Batch Oodle decompression with the 13.40 Mac library: records [u32 clen][u32 ulen][bytes] in, raw blocks out.
#include <dlfcn.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
typedef intptr_t (*Decompress)(const void*, intptr_t, void*, intptr_t, int, int, int, void*, intptr_t, void*, void*, void*, intptr_t, int);
int main(int argc, char** argv) {
    if (argc != 4) { fprintf(stderr, "usage: oodle <dylib> <in> <out>\n"); return 2; }
    void* lib = dlopen(argv[1], RTLD_NOW); if (!lib) { fprintf(stderr, "%s\n", dlerror()); return 1; }
    Decompress decompress = (Decompress)dlsym(lib, "OodleLZ_Decompress");
    FILE* in = fopen(argv[2], "rb"); FILE* out = fopen(argv[3], "wb");
    if (!decompress || !in || !out) return 1;
    uint32_t head[2]; int n = 0;
    while (fread(head, 4, 2, in) == 2) {
        unsigned char* c = malloc(head[0]); unsigned char* u = malloc(head[1]);
        if (fread(c, 1, head[0], in) != head[0]) return 1;
        intptr_t got = decompress(c, head[0], u, head[1], 1, 0, 0, NULL, 0, NULL, NULL, NULL, 0, 3);
        if (got != (intptr_t)head[1]) { fprintf(stderr, "block %d: got %ld of %u\n", n, (long)got, head[1]); return 1; }
        fwrite(u, 1, head[1], out); free(c); free(u); ++n;
    }
    fclose(out); return 0;
}
