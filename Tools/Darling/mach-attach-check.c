#include <mach/mach.h>
#include <mach/mach_vm.h>
#include <stdint.h>
#include <stdio.h>
#include <sys/wait.h>
#include <unistd.h>

static volatile uint32_t marker = 0x53415455;

int main(void) {
    int keep_alive[2];
    if (pipe(keep_alive) == -1) {
        perror("pipe");
        return 1;
    }

    pid_t child = fork();
    if (child == 0) {
        close(keep_alive[1]);
        char ignored;
        (void)read(keep_alive[0], &ignored, 1);
        _exit(0);
    }

    close(keep_alive[0]);
    if (child < 0) {
        perror("fork");
        close(keep_alive[1]);
        return 1;
    }

    mach_port_t child_task = MACH_PORT_NULL;
    kern_return_t result = task_for_pid(mach_task_self(), child, &child_task);
    printf("task_for_pid(child) = %d (%s)\n", result, mach_error_string(result));

    uint32_t actual = 0;
    mach_vm_size_t count = 0;
    if (result == KERN_SUCCESS) {
        result = mach_vm_read_overwrite(child_task, (mach_vm_address_t)&marker, sizeof(marker),
                                       (mach_vm_address_t)&actual, &count);
        printf("mach_vm_read_overwrite = %d, bytes = %llu, marker = %08x\n",
               result, (unsigned long long)count, actual);
        mach_port_deallocate(mach_task_self(), child_task);
    }

    close(keep_alive[1]);
    waitpid(child, NULL, 0);
    return result == KERN_SUCCESS && count == sizeof(marker) && actual == marker ? 0 : 1;
}
