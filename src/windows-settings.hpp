#pragma once
#include "platform.hpp"

namespace zb {
bool starts_at_sign_in();
void set_start_at_sign_in(bool enabled);
bool is_markdown_default();
void open_markdown_defaults(HWND owner);
}
