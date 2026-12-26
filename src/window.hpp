#pragma once
#include "platform.hpp"
#include <vector>

namespace zb {
int run_window(HINSTANCE instance, const fs::path& app, std::vector<fs::path> files, bool background);
}
