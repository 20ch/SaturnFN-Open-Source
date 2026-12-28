#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

// Compile supplied MSL using the OS driver. This checks Metal syntax and entry
// points only: it does not manufacture a UE shader map or a .metallib archive.
int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc != 2) { fprintf(stderr, "usage: metal-check shader.metal\n"); return 2; }
        NSError *error = nil;
        NSString *source = [NSString stringWithContentsOfFile:[NSString stringWithUTF8String:argv[1]] encoding:NSUTF8StringEncoding error:&error];
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        MTLCompileOptions *options = [MTLCompileOptions new];
        options.languageVersion = MTLLanguageVersion2_1;
        id<MTLLibrary> library = source && device ? [device newLibraryWithSource:source options:options error:&error] : nil;
        NSDictionary *result = @{ @"compiled": @(library != nil), @"language": @"Metal 2.1", @"device": device.name ?: @"unavailable",
            @"functions": library.functionNames ?: @[], @"unrealShaderMapProduced": @NO,
            @"error": error.localizedDescription ?: (device ? @"" : @"No Metal device") };
        NSData *json = [NSJSONSerialization dataWithJSONObject:result options:NSJSONWritingPrettyPrinted error:nil];
        fwrite(json.bytes, 1, json.length, stdout); fputc('\n', stdout);
        return library ? 0 : 1;
    }
}
