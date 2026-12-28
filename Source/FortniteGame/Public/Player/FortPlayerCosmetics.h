#pragma once

#include "FortniteGame/Public/Gameplay/FortSessionAdmission.h"
#include <algorithm>
#include <array>
#include <istream>
#include <map>
#include <string>
#include <string_view>
#include <vector>

// A player's equipped locker, as the SaturnFN server resolved it, keyed by
// FortAthenaLoadout member: Character, Backpack, Pickaxe, Glider,
// SkyDiveContrail, Dance0 to Dance5 and Wrap0 to Wrap6.
struct FPlayerCosmetics
{
    // Member -> item identifier. An empty identifier leaves the slot empty.
    std::map<std::string, std::string> Ids;
    // Member -> /Game asset path, loaded when the item is not in memory yet.
    std::map<std::string, std::string> Paths;
    // Member -> variant channel -> active style.
    std::map<std::string, std::map<std::string, std::string>> Variants;
};

// The checks shared by the host's command-line locker and the file of every
// participant's locker, which the launcher writes from the server's data.
namespace FortPlayerCosmetics
{
    inline constexpr std::array<std::string_view, 5> LoadoutMembers{"Character", "Backpack", "Pickaxe", "Glider", "SkyDiveContrail"};
    // LateGame Arena's largest match; every other mode reserves at most 16.
    inline constexpr size_t MaxPlayers = 100;

    inline bool IsAsciiWord(unsigned char C)
    {
        return (C >= 'a' && C <= 'z') || (C >= 'A' && C <= 'Z') || (C >= '0' && C <= '9') || C == '_';
    }

    inline bool IsLoadoutMember(std::string_view Member)
    {
        return std::find(LoadoutMembers.begin(), LoadoutMembers.end(), Member) != LoadoutMembers.end();
    }

    inline bool IsDanceMember(std::string_view Member)
    {
        return Member.size() == 6 && Member.starts_with("Dance") && Member.back() >= '0' && Member.back() <= '5';
    }

    inline constexpr int WrapCount = 7;
    inline bool IsWrapMember(std::string_view Member)
    {
        return Member.size() == 5 && Member.starts_with("Wrap") && Member.back() >= '0' && Member.back() < '0' + WrapCount;
    }

    inline bool IsMember(std::string_view Member) { return IsLoadoutMember(Member) || IsDanceMember(Member) || IsWrapMember(Member); }

    inline bool IsItemIdentifier(std::string_view Value)
    {
        return !Value.empty() && Value.size() <= 256 && std::all_of(Value.begin(), Value.end(), IsAsciiWord);
    }

    inline bool IsAssetPath(std::string_view Value)
    {
        return Value.size() <= 1024 && Value.starts_with("/Game/") && Value.find("..") == std::string_view::npos &&
            std::all_of(Value.begin(), Value.end(), [](unsigned char C) { return IsAsciiWord(C) || C == '/' || C == '.' || C == '-'; });
    }

    // A variant channel or style name, such as Material or Particle.Stage3.
    inline bool IsStyleTag(std::string_view Value)
    {
        return !Value.empty() && Value.size() <= 128 &&
            std::all_of(Value.begin(), Value.end(), [](unsigned char C) { return IsAsciiWord(C) || C == '.'; });
    }

    inline std::vector<std::string_view> SplitWords(std::string_view Line)
    {
        std::vector<std::string_view> Words;
        while (!Line.empty())
        {
            const auto Space = Line.find(' ');
            Words.push_back(Line.substr(0, Space));
            if (Space == std::string_view::npos) break;
            Line.remove_prefix(Space + 1);
        }
        return Words;
    }

    // One directive of the participants' file:
    //   <account> item <Member> <Identifier>
    //   <account> path <Member> </Game/Path.Asset>
    //   <account> style <Member> <Channel> <Active>
    inline bool AddDirective(std::string_view Line, std::map<std::string, FPlayerCosmetics>& Players)
    {
        const auto Words = SplitWords(Line);
        if (Words.size() < 4 || !FortSessionAdmission::IsAccountId(Words[0]) || !IsMember(Words[2])) return false;
        const std::string Account(Words[0]), Member(Words[2]);
        if (!Players.contains(Account))
        {
            if (Players.size() >= MaxPlayers) return false;
            // Members the server left out are empty, never inherited from another locker.
            for (const auto Name : LoadoutMembers) Players[Account].Ids[std::string(Name)];
        }
        auto& Player = Players[Account];
        const auto Kind = Words[1];
        if (Kind == "item" && Words.size() == 4 && IsItemIdentifier(Words[3]))
            Player.Ids[Member] = Words[3];
        else if (Kind == "path" && Words.size() == 4 && IsAssetPath(Words[3]))
            Player.Paths[Member] = Words[3];
        else if (Kind == "style" && Words.size() == 5 && IsStyleTag(Words[3]) && IsStyleTag(Words[4]))
            Player.Variants[Member][std::string(Words[3])] = Words[4];
        else
            return false;
        return true;
    }

    // Replaces Players only when the whole file is valid and every locker has its outfit.
    inline bool ReadPlayers(std::istream& Input, std::map<std::string, FPlayerCosmetics>& Players)
    {
        std::map<std::string, FPlayerCosmetics> Read;
        for (std::string Line; std::getline(Input, Line);)
            if (!Line.empty() && !AddDirective(Line, Read)) return false;
        if (std::any_of(Read.begin(), Read.end(), [](const auto& Entry) { return Entry.second.Ids.at("Character").empty(); })) return false;
        Players = std::move(Read);
        return true;
    }
}
