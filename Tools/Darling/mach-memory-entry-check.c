#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <stdint.h>
#include <stdio.h>
#include <unistd.h>

static int succeeded(const char *operation, kern_return_t result) {
    if (result == KERN_SUCCESS)
        return 1;
    fprintf(stderr, "%s = %d (%s)\n", operation, result, mach_error_string(result));
    return 0;
}

int main(void) {
    vm_map_t task = mach_task_self();
    memory_object_size_t size = (memory_object_size_t)getpagesize();
    mach_vm_address_t source = 0;
    if (!succeeded("mach_vm_allocate", mach_vm_allocate(task, &source, size, VM_FLAGS_ANYWHERE)))
        return 1;

    volatile uint32_t *source_value = (volatile uint32_t *)(uintptr_t)source;
    *source_value = 0x53415455;
    vm_prot_t access = VM_PROT_READ | VM_PROT_WRITE;
    mach_port_t entry = MACH_PORT_NULL;
    if (!succeeded("mach_make_memory_entry_64",
                   mach_make_memory_entry_64(task, &size, source, access, &entry, MACH_PORT_NULL)))
        return 1;

    mach_vm_address_t alias = 0;
    if (!succeeded("mach_vm_map", mach_vm_map(task, &alias, size, 0, VM_FLAGS_ANYWHERE,
                                            entry, 0, FALSE, access, access, VM_INHERIT_NONE)))
        return 1;

    volatile uint32_t *alias_value = (volatile uint32_t *)(uintptr_t)alias;
    if (*alias_value != 0x53415455) {
        fputs("The alias did not read the original value\n", stderr);
        return 1;
    }
    *alias_value = 0x4D414348;
    if (*source_value != 0x4D414348) {
        fputs("Writing to the alias did not update the original mapping\n", stderr);
        return 1;
    }

    mach_vm_deallocate(task, alias, size);
    mach_vm_deallocate(task, source, size);
    mach_port_deallocate(task, entry);
    puts("Mach memory entry shared the same writable pages");
    return 0;
}
