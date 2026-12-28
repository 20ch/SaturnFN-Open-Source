#pragma once

#include "Runtime/Core/Public/CoreMinimal.h"

namespace FortAI
{
    // A remote call cannot be preempted. Check elapsed time between items and
    // always finish at least one, so a slow item cannot starve the rest forever.
    template<typename Clock, typename Work>
    size_t RunWorkSlice(size_t Begin, size_t Count, size_t MaximumItems, uint64 Milliseconds, Clock&& Now, Work&& Process)
    {
        const uint64 Start = Now();
        size_t Done = 0;
        while (Begin < Count && Done < MaximumItems && (Done == 0 || Now() - Start < Milliseconds))
        {
            Process(Begin++);
            ++Done;
        }
        return Done;
    }
}
