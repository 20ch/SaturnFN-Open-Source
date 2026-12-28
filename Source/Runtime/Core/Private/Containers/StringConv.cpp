#include "Runtime/Core/Public/Containers/StringConv.h"
#include "Runtime/Core/Public/HAL/WindowsPlatform.h"

#include <algorithm>
#include <cctype>
#include <cstdlib>
#if FORT_PLATFORM_MAC
#include <CoreFoundation/CoreFoundation.h>
#endif

namespace FStringConv
{
    std::wstring ToWide(std::string_view Narrow)
    {
        if (Narrow.empty())
        {
            return std::wstring();
        }

        #if FORT_PLATFORM_MAC
        CFStringRef Text = CFStringCreateWithBytes(nullptr, reinterpret_cast<const UInt8*>(Narrow.data()), Narrow.size(), kCFStringEncodingUTF8, false);
        if (Text == nullptr) return {};
        const CFIndex Length = CFStringGetLength(Text);
        std::wstring Result(static_cast<size_t>(Length), L'\0');
        CFIndex BytesUsed = 0;
        CFStringGetBytes(Text, CFRangeMake(0, Length), kCFStringEncodingUTF32LE, 0, false,
            reinterpret_cast<UInt8*>(Result.data()), Result.size() * sizeof(wchar_t), &BytesUsed);
        CFRelease(Text);
        Result.resize(static_cast<size_t>(BytesUsed) / sizeof(wchar_t));
        return Result;
        #else
        const int Required = ::MultiByteToWideChar(CP_UTF8, 0, Narrow.data(), static_cast<int>(Narrow.size()), nullptr, 0);
        if (Required <= 0)
        {
            return std::wstring();
        }

        std::wstring Result(static_cast<size_t>(Required), L'\0');
        ::MultiByteToWideChar(CP_UTF8, 0, Narrow.data(), static_cast<int>(Narrow.size()), Result.data(), Required);
        return Result;
        #endif
    }

    std::string ToNarrow(std::wstring_view Wide)
    {
        if (Wide.empty())
        {
            return std::string();
        }

        #if FORT_PLATFORM_MAC
        CFStringRef Text = CFStringCreateWithBytes(nullptr, reinterpret_cast<const UInt8*>(Wide.data()), Wide.size() * sizeof(wchar_t), kCFStringEncodingUTF32LE, false);
        if (Text == nullptr) return {};
        const CFIndex Length = CFStringGetLength(Text);
        std::string Result(static_cast<size_t>(CFStringGetMaximumSizeForEncoding(Length, kCFStringEncodingUTF8)), '\0');
        CFIndex BytesUsed = 0;
        CFStringGetBytes(Text, CFRangeMake(0, Length), kCFStringEncodingUTF8, 0, false,
            reinterpret_cast<UInt8*>(Result.data()), Result.size(), &BytesUsed);
        CFRelease(Text);
        Result.resize(static_cast<size_t>(BytesUsed));
        return Result;
        #else
        const int Required = ::WideCharToMultiByte(CP_UTF8, 0, Wide.data(), static_cast<int>(Wide.size()), nullptr, 0, nullptr, nullptr);
        if (Required <= 0)
        {
            return std::string();
        }

        std::string Result(static_cast<size_t>(Required), '\0');
        ::WideCharToMultiByte(CP_UTF8, 0, Wide.data(), static_cast<int>(Wide.size()), Result.data(), Required, nullptr, nullptr);
        return Result;
        #endif
    }

    std::u16string ToGameString(std::wstring_view Wide)
    {
        std::u16string Result;
        for (wchar_t Character : Wide)
        {
            const uint32 CodePoint = static_cast<uint32>(Character);
            if constexpr (sizeof(wchar_t) == 2)
            {
                Result.push_back(static_cast<char16_t>(CodePoint));
            }
            else if (CodePoint <= 0xFFFF)
            {
                Result.push_back(static_cast<char16_t>(CodePoint));
            }
            else if (CodePoint <= 0x10FFFF)
            {
                const uint32 Value = CodePoint - 0x10000;
                Result.push_back(static_cast<char16_t>(0xD800 + (Value >> 10)));
                Result.push_back(static_cast<char16_t>(0xDC00 + (Value & 0x3FF)));
            }
            else Result.push_back(u'\uFFFD');
        }
        return Result;
    }

    std::wstring FromGameString(std::u16string_view Text)
    {
        std::wstring Result;
        for (size_t Index = 0; Index < Text.size(); ++Index)
        {
            uint32 CodePoint = Text[Index];
            if constexpr (sizeof(wchar_t) == 4)
            {
                if (CodePoint >= 0xD800 && CodePoint <= 0xDBFF && Index + 1 < Text.size() && Text[Index + 1] >= 0xDC00 && Text[Index + 1] <= 0xDFFF)
                {
                    CodePoint = 0x10000 + ((CodePoint - 0xD800) << 10) + (Text[++Index] - 0xDC00);
                }
                else if (CodePoint >= 0xD800 && CodePoint <= 0xDFFF) CodePoint = 0xFFFD;
            }
            Result.push_back(static_cast<wchar_t>(CodePoint));
        }
        return Result;
    }

    std::string TrimWhitespace(std::string_view Value)
    {
        size_t First = 0;
        while (First < Value.size() && std::isspace(static_cast<unsigned char>(Value[First])) != 0)
        {
            ++First;
        }

        size_t Last = Value.size();
        while (Last > First && std::isspace(static_cast<unsigned char>(Value[Last - 1])) != 0)
        {
            --Last;
        }

        return std::string(Value.substr(First, Last - First));
    }

    std::string ToLower(std::string_view Value)
    {
        std::string Result(Value);
        std::transform(Result.begin(), Result.end(), Result.begin(), [](unsigned char Character) { return static_cast<char>(std::tolower(Character)); });
        return Result;
    }

    bool EqualsIgnoreCase(std::string_view Left, std::string_view Right)
    {
        if (Left.size() != Right.size())
        {
            return false;
        }

        for (size_t Index = 0; Index < Left.size(); ++Index)
        {
            if (std::tolower(static_cast<unsigned char>(Left[Index])) != std::tolower(static_cast<unsigned char>(Right[Index])))
            {
                return false;
            }
        }

        return true;
    }

    bool StartsWithIgnoreCase(std::string_view Value, std::string_view Prefix)
    {
        return Value.size() >= Prefix.size() && EqualsIgnoreCase(Value.substr(0, Prefix.size()), Prefix);
    }

    std::vector<std::string> SplitBy(std::string_view Value, char Delimiter)
    {
        std::vector<std::string> Result;
        size_t Start = 0;

        while (Start <= Value.size())
        {
            const size_t Found = Value.find(Delimiter, Start);
            if (Found == std::string_view::npos)
            {
                Result.emplace_back(Value.substr(Start));
                break;
            }

            Result.emplace_back(Value.substr(Start, Found - Start));
            Start = Found + 1;
        }

        return Result;
    }

    std::string ToHex(uint64 Value)
    {
        static constexpr char Digits[] = "0123456789ABCDEF";

        char Buffer[19] = { '0', 'x' };
        int Position = 2;

        bool bLeading = true;
        for (int Shift = 60; Shift >= 0; Shift -= 4)
        {
            const uint8 Nibble = static_cast<uint8>((Value >> Shift) & 0xF);
            if (bLeading && Nibble == 0 && Shift != 0)
            {
                continue;
            }

            bLeading = false;
            Buffer[Position++] = Digits[Nibble];
        }

        return std::string(Buffer, static_cast<size_t>(Position));
    }

    std::string ToHexBytes(const uint8* Bytes, size_t Count)
    {
        static constexpr char Digits[] = "0123456789ABCDEF";

        std::string Result;
        Result.reserve(Count * 3);

        for (size_t Index = 0; Index < Count; ++Index)
        {
            if (Index != 0)
            {
                Result.push_back(' ');
            }

            Result.push_back(Digits[Bytes[Index] >> 4]);
            Result.push_back(Digits[Bytes[Index] & 0xF]);
        }

        return Result;
    }

    bool ParseBool(std::string_view Value, bool DefaultValue)
    {
        const std::string Trimmed = TrimWhitespace(Value);
        if (Trimmed.empty())
        {
            return DefaultValue;
        }

        if (EqualsIgnoreCase(Trimmed, "true") || Trimmed == "1" || EqualsIgnoreCase(Trimmed, "yes") || EqualsIgnoreCase(Trimmed, "on"))
        {
            return true;
        }

        if (EqualsIgnoreCase(Trimmed, "false") || Trimmed == "0" || EqualsIgnoreCase(Trimmed, "no") || EqualsIgnoreCase(Trimmed, "off"))
        {
            return false;
        }

        return DefaultValue;
    }

    int64 ParseInt(std::string_view Value, int64 DefaultValue)
    {
        const std::string Trimmed = TrimWhitespace(Value);
        if (Trimmed.empty())
        {
            return DefaultValue;
        }

        char* End = nullptr;
        const long long Parsed = std::strtoll(Trimmed.c_str(), &End, 0);
        if (End == Trimmed.c_str())
        {
            return DefaultValue;
        }

        return static_cast<int64>(Parsed);
    }

    double ParseDouble(std::string_view Value, double DefaultValue)
    {
        const std::string Trimmed = TrimWhitespace(Value);
        if (Trimmed.empty())
        {
            return DefaultValue;
        }

        char* End = nullptr;
        const double Parsed = std::strtod(Trimmed.c_str(), &End);
        if (End == Trimmed.c_str())
        {
            return DefaultValue;
        }

        return Parsed;
    }
}
