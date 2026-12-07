#pragma once

#include <filesystem>
#include <functional>

namespace realsteel::ios {

using Play = std::function<void(std::filesystem::path game, std::filesystem::path update)>;
bool ShowLauncher(const std::filesystem::path& documents,
                  const std::filesystem::path& user_data, Play play);

}  // namespace realsteel::ios
