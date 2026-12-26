#pragma once

#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <filesystem>
#include <functional>
#include <stdexcept>
#include <string>
#include <string_view>
#include <nlohmann/json.hpp>

namespace zb {
namespace fs = std::filesystem;
using Json = nlohmann::json;

struct Handle {
    HANDLE value;
    explicit Handle(HANDLE handle) : value(handle) {}
    ~Handle() { if (*this) CloseHandle(value); }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    explicit operator bool() const { return value && value != INVALID_HANDLE_VALUE; }
    operator HANDLE() const { return value; }
};

std::wstring wide(std::string_view text);
std::string utf8(std::wstring_view text);
std::wstring folded(std::wstring_view text);
bool equal_path(const fs::path& left, const fs::path& right);
bool inside_path(const fs::path& parent, const fs::path& path);
fs::path absolute_path(const fs::path& path);
fs::path program_path();
fs::path program_folder();
std::string text_field(const Json& value, const char* name);
std::string fingerprint(std::string_view bytes);
std::string unique_id();
std::string percent_decode(std::string_view url);
std::string url_path(std::string_view path);
using FilePrefix = std::function<void(std::string_view)>;
std::string read_file(const fs::path& path, const FilePrefix& preview = {});
void write_all(HANDLE stream, std::string_view bytes);
void atomic_write(const fs::path& path, std::string_view bytes, bool replace);
[[noreturn]] void fail_win(std::string_view operation, DWORD error = GetLastError());

std::string parent_key(std::string_view key);
std::string leaf_key(std::string_view key);
bool key_within(std::string_view folder, std::string_view key);
std::string normalize_text(std::string_view text);

struct TextFile {
    enum class Encoding { Utf8, Utf8Bom, Utf16LE, Utf16BE, Gb18030 };
    std::string body;
    std::string eol = "\n";
    Encoding encoding = Encoding::Utf8;
    static TextFile decode(std::string_view bytes);
    std::string encode(std::string_view text) const;
    const char* encoding_name() const;
};
}
