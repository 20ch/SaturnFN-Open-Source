#import <Foundation/Foundation.h>
#import <Metal/Metal.h>

static MTLVertexFormat formatForAttribute(MTLDataType type) {
    switch (type) {
        case MTLDataTypeFloat: return MTLVertexFormatFloat;
        case MTLDataTypeFloat2: return MTLVertexFormatFloat2;
        case MTLDataTypeFloat3: return MTLVertexFormatFloat3;
        case MTLDataTypeFloat4: return MTLVertexFormatFloat4;
        case MTLDataTypeHalf: return MTLVertexFormatHalf;
        case MTLDataTypeHalf2: return MTLVertexFormatHalf2;
        case MTLDataTypeHalf3: return MTLVertexFormatHalf3;
        case MTLDataTypeHalf4: return MTLVertexFormatHalf4;
        case MTLDataTypeInt: return MTLVertexFormatInt;
        case MTLDataTypeInt2: return MTLVertexFormatInt2;
        case MTLDataTypeInt3: return MTLVertexFormatInt3;
        case MTLDataTypeInt4: return MTLVertexFormatInt4;
        case MTLDataTypeUInt: return MTLVertexFormatUInt;
        case MTLDataTypeUInt2: return MTLVertexFormatUInt2;
        case MTLDataTypeUInt3: return MTLVertexFormatUInt3;
        case MTLDataTypeUInt4: return MTLVertexFormatUInt4;
        default: return MTLVertexFormatInvalid;
    }
}

// Link supplied translated vertex/pixel functions as a triangle pipeline.
// The descriptor deliberately uses shader-compatible synthetic vertex formats:
// this detects varying/output/topology failures, not the live UE vertex ABI.
int main(int argc, const char **argv) {
    @autoreleasepool {
        if (argc < 3 || argc > 4) {
            fprintf(stderr, "usage: metal-pipeline-check vertex.metal pixel.metal [color-mask]\n");
            return 2;
        }
        unsigned long mask = 31;
        if (argc == 4) {
            char *end = nullptr;
            mask = strtoul(argv[3], &end, 0);
            if (!end || *end || mask > 255) { fprintf(stderr, "invalid color output mask\n"); return 2; }
        }
        NSError *error = nil;
        id<MTLDevice> device = MTLCreateSystemDefaultDevice();
        MTLCompileOptions *options = [MTLCompileOptions new];
        options.languageVersion = MTLLanguageVersion2_1;
        NSMutableArray<id<MTLLibrary>> *libraries = [NSMutableArray array];
        for (int i = 1; i <= 2 && device; i++) {
            NSString *source = [NSString stringWithContentsOfFile:[NSString stringWithUTF8String:argv[i]] encoding:NSUTF8StringEncoding error:&error];
            id<MTLLibrary> library = source ? [device newLibraryWithSource:source options:options error:&error] : nil;
            if (!library) break;
            [libraries addObject:library];
        }
        id<MTLFunction> vertex = nil, pixel = nil;
        if (libraries.count == 2 && libraries[0].functionNames.count == 1 && libraries[1].functionNames.count == 1) {
            vertex = [libraries[0] newFunctionWithName:libraries[0].functionNames[0]];
            pixel = [libraries[1] newFunctionWithName:libraries[1].functionNames[0]];
        }
        id<MTLRenderPipelineState> pipeline = nil;
        if (vertex.functionType == MTLFunctionTypeVertex && pixel.functionType == MTLFunctionTypeFragment) {
            MTLVertexDescriptor *vd = [MTLVertexDescriptor vertexDescriptor];
            bool valid = true;
            NSUInteger stride = 0;
            for (MTLVertexAttribute *attribute in vertex.vertexAttributes) {
                if (!attribute.active) continue;
                const auto format = formatForAttribute(attribute.attributeType);
                if (format == MTLVertexFormatInvalid || attribute.attributeIndex >= 31) {
                    error = [NSError errorWithDomain:@"MetalPipelineCheck" code:1 userInfo:@{
                        NSLocalizedDescriptionKey: [NSString stringWithFormat:@"Unsupported shader vertex attribute %@", attribute.name]
                    }];
                    valid = false;
                    break;
                }
                auto entry = vd.attributes[attribute.attributeIndex];
                entry.bufferIndex = 30;
                entry.offset = stride;
                entry.format = format;
                stride += 16;
            }
            if (stride) vd.layouts[30].stride = stride;
            MTLRenderPipelineDescriptor *descriptor = [MTLRenderPipelineDescriptor new];
            descriptor.vertexFunction = vertex; descriptor.fragmentFunction = pixel; descriptor.vertexDescriptor = vd;
            descriptor.depthAttachmentPixelFormat = MTLPixelFormatDepth32Float;
            descriptor.inputPrimitiveTopology = MTLPrimitiveTopologyClassTriangle;
            for (int i = 0; i < 8; i++) if (mask & (1ul << i)) descriptor.colorAttachments[i].pixelFormat = MTLPixelFormatRGBA16Float;
            if (valid) pipeline = [device newRenderPipelineStateWithDescriptor:descriptor error:&error];
        }
        NSDictionary *result = @{ @"linked": @(pipeline != nil), @"language": @"Metal 2.1", @"device": device.name ?: @"unavailable",
            @"vertex": vertex.name ?: @"", @"pixel": pixel.name ?: @"", @"colorMask": @(mask),
            @"validation": @"shader-interface-and-triangle-link", @"vertexDescriptor": @"synthetic shader-compatible formats", @"runtimeCompatible": @NO,
            @"error": error.localizedDescription ?: (device ? (pipeline ? @"" : @"Expected one vertex and one pixel function") : @"No Metal device") };
        NSData *json = [NSJSONSerialization dataWithJSONObject:result options:NSJSONWritingPrettyPrinted error:nil];
        fwrite(json.bytes, 1, json.length, stdout); fputc('\n', stdout);
        return pipeline ? 0 : 1;
    }
}
