#include "Runtime/Core/Public/Misc/Paths.h"
#include "Runtime/Core/Public/HAL/PlatformDetection.h"
#include "Runtime/Core/Public/HAL/PlatformMisc.h"

#include "Runtime/Core/Public/Containers/StringConv.h"

#include <algorithm>
#if FORT_PLATFORM_WINDOWS
#include <filesystem>
#else
#include <cerrno>
#include <sys/stat.h>
#endif

namespace
{
#if FORT_PLATFORM_WINDOWS
    constexpr wchar_t PathSeparator = L'\\';
#else
    constexpr wchar_t PathSeparator = L'/';

    mode_t FileMode(const std::string& Path)
    {
        struct stat Info{};
        return ::stat(Path.c_str(), &Info) == 0 ? Info.st_mode : 0;
    }

    bool CreateNativeDirectories(const std::string& Path)
    {
        if (::mkdir(Path.c_str(), 0777) == 0)
            return true;
        if (errno != ENOENT)
            return S_ISDIR(FileMode(Path));

        const size_t LastComponent = Path.find_last_not_of('/');
        const size_t Separator = Path.rfind('/', LastComponent);
        if (Separator == std::string::npos || Separator == 0 ||
            !CreateNativeDirectories(Path.substr(0, Separator)))
            return false;
        return ::mkdir(Path.c_str(), 0777) == 0 || S_ISDIR(FileMode(Path));
    }
#endif
}

namespace FPaths
{
    std::wstring GetExecutableDirectory()
    {
        return GetParentDirectory(FPlatformMisc::GetExecutablePath());
    }

    std::wstring GetParentDirectory(const std::wstring& Path)
    {
        std::wstring Normalized = NormalizeSeparators(Path);
        while (Normalized.size() > 1 && Normalized.back() == PathSeparator) Normalized.pop_back();
        const size_t Separator = Normalized.find_last_of(PathSeparator);
        if (Separator == std::wstring::npos)
        {
            return std::wstring();
        }

        return Separator == 0 ? Normalized.substr(0, 1) : Normalized.substr(0, Separator);
    }

    std::wstring Combine(const std::wstring& Left, const std::wstring& Right)
    {
        if (Left.empty())
        {
            return NormalizeSeparators(Right);
        }

        if (Right.empty())
        {
            return NormalizeSeparators(Left);
        }

        std::wstring Result = NormalizeSeparators(Left);
        if (Result.back() != PathSeparator)
        {
            Result.push_back(PathSeparator);
        }

        std::wstring Suffix = NormalizeSeparators(Right);
        if (!Suffix.empty() && Suffix.front() == PathSeparator)
        {
            Suffix.erase(Suffix.begin());
        }

        Result.append(Suffix);
        return Result;
    }

    std::wstring NormalizeSeparators(const std::wstring& Path)
    {
        std::wstring Result = Path;
        std::replace(Result.begin(), Result.end(), PathSeparator == L'/' ? L'\\' : L'/', PathSeparator);
        return Result;
    }

    bool FileExists(const std::wstring& Path)
    {
#if FORT_PLATFORM_WINDOWS
        std::error_code Error;
        return std::filesystem::is_regular_file(std::filesystem::path(Path), Error);
#else
        return S_ISREG(FileMode(FStringConv::ToNarrow(Path)));
#endif
    }

    bool DirectoryExists(const std::wstring& Path)
    {
#if FORT_PLATFORM_WINDOWS
        std::error_code Error;
        return std::filesystem::is_directory(std::filesystem::path(Path), Error);
#else
        return S_ISDIR(FileMode(FStringConv::ToNarrow(Path)));
#endif
    }

    bool CreateDirectoryTree(const std::wstring& Path)
    {
        if (Path.empty() || DirectoryExists(Path))
        {
            return true;
        }

#if FORT_PLATFORM_WINDOWS
        std::error_code Error;
        return std::filesystem::create_directories(std::filesystem::path(Path), Error) || DirectoryExists(Path);
#else
        return CreateNativeDirectories(FStringConv::ToNarrow(Path));
#endif
    }

    std::wstring FindBuildRoot(const std::wstring& StartDirectory)
    {
        std::wstring Current = NormalizeSeparators(StartDirectory);

        while (!Current.empty())
        {
            if (DirectoryExists(Combine(Current, L"FortniteGame")) && DirectoryExists(Combine(Current, L"Engine")))
            {
                return Current;
            }

            const std::wstring Parent = GetParentDirectory(Current);
            if (Parent == Current)
            {
                break;
            }

            Current = Parent;
        }

        return std::wstring();
    }
}
