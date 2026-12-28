#import <Foundation/Foundation.h>
#import <objc/runtime.h>
#include <indium/device.hpp>

@protocol SaturnDarlingMetalDevice
- (std::shared_ptr<Indium::Device>)device;
@end

static NSString *readDeviceName(id<SaturnDarlingMetalDevice> object, SEL) {
    const auto device = [object device];
    if (!device)
        return nil;

    const auto name = device->name();
    return [NSString stringWithUTF8String:name.c_str()];
}

__attribute__((constructor))
static void addMetalDeviceName(void) {
    Class deviceClass = objc_lookUpClass("MTLDeviceInternal");
    if (deviceClass && !class_getInstanceMethod(deviceClass, @selector(name)))
        class_addMethod(deviceClass, @selector(name), reinterpret_cast<IMP>(readDeviceName), "@@:");
}
