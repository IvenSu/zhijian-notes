#include "platform.hpp"
#include <bcrypt.h>
#include <objbase.h>
#include <algorithm>
#include <array>
#include <climits>
#include <cstdio>

namespace zb {
std::wstring decode(std::string_view value, UINT page) {
    if (value.empty()) return {};
    if (value.size() > INT_MAX) throw std::runtime_error("文本过大。");
    auto size = static_cast<int>(value.size());
    int count = MultiByteToWideChar(page, MB_ERR_INVALID_CHARS, value.data(), size, nullptr, 0);
    if (!count) throw std::runtime_error("文件编码异常，无法完整读取。");
    std::wstring result(count, L'\0');
    if (!MultiByteToWideChar(page, MB_ERR_INVALID_CHARS, value.data(), size, result.data(), count))
        throw std::runtime_error("文件编码异常，无法完整读取。");
    return result;
}

std::string encode(std::wstring_view value, UINT page) {
    if (value.empty()) return {};
    if (value.size() > INT_MAX) throw std::runtime_error("文本过大。");
    auto size = static_cast<int>(value.size());
    int count = WideCharToMultiByte(page, WC_ERR_INVALID_CHARS, value.data(), size, nullptr, 0, nullptr, nullptr);
    if (!count) throw std::runtime_error("文本包含无效字符。");
    std::string result(count, '\0');
    if (!WideCharToMultiByte(page, WC_ERR_INVALID_CHARS, value.data(), size, result.data(), count, nullptr, nullptr))
        throw std::runtime_error("文本包含无效字符。");
    return result;
}

std::wstring wide(std::string_view text) { return decode(text, CP_UTF8); }
std::string utf8(std::wstring_view text) { return encode(text, CP_UTF8); }

std::wstring folded(std::wstring_view text) {
    std::wstring key(text);
    if (!key.empty()) CharUpperBuffW(key.data(), static_cast<DWORD>(key.size()));
    return key;
}

bool equal_path(const fs::path& left, const fs::path& right) {
    return CompareStringOrdinal(left.c_str(), -1, right.c_str(), -1, TRUE) == CSTR_EQUAL;
}

bool inside_path(const fs::path& parent, const fs::path& path) {
    auto entry = path.begin();
    for (const auto& part : parent) {
        if (entry == path.end() || !equal_path(part, *entry)) return false;
        ++entry;
    }
    return true;
}

fs::path absolute_path(const fs::path& path) {
    fs::path result = fs::absolute(path).lexically_normal();
    result.make_preferred();
    if (result != result.root_path() && !result.has_filename()) result = result.parent_path();
    return result;
}

fs::path program_path() {
    std::wstring path(32768, L'\0');
    DWORD count = GetModuleFileNameW(nullptr, path.data(), static_cast<DWORD>(path.size()));
    if (!count || count == path.size()) fail_win("读取程序路径");
    path.resize(count);
    return fs::path(path);
}

fs::path program_folder() { return program_path().parent_path(); }

std::string text_field(const Json& value, const char* name) {
    const auto it = value.find(name);
    if (it == value.end() || it->is_null()) return {};
    if (!it->is_string()) throw std::runtime_error(std::string("参数必须为文本：") + name);
    return it->get<std::string>();
}

std::string fingerprint(std::string_view bytes) {
    if (bytes.size() > ULONG_MAX) throw std::runtime_error("文件过大。");
    std::array<UCHAR,32> hash{};
    if (BCryptHash(BCRYPT_SHA256_ALG_HANDLE, nullptr, 0,
        reinterpret_cast<PUCHAR>(const_cast<char*>(bytes.data())), static_cast<ULONG>(bytes.size()),
        hash.data(), static_cast<ULONG>(hash.size())) < 0)
        throw std::runtime_error("无法读取文件版本。");
    constexpr char hex[] = "0123456789ABCDEF";
    std::string version;
    for (auto byte : hash) {
        version += hex[byte >> 4];
        version += hex[byte & 15];
    }
    return version;
}

std::string unique_id() {
    GUID id{};
    wchar_t chars[40];
    if (FAILED(CoCreateGuid(&id)) || !StringFromGUID2(id, chars, 40))
        throw std::runtime_error("无法生成唯一文件名。");
    std::string text = utf8(chars);
    std::erase_if(text, [](char ch) { return ch == '-' || ch == '{' || ch == '}'; });
    return text;
}

std::string percent_decode(std::string_view url) {
    auto digit = [](char ch) {
        if (ch >= '0' && ch <= '9') return ch - '0';
        if (ch >= 'a' && ch <= 'f') return ch - 'a' + 10;
        if (ch >= 'A' && ch <= 'F') return ch - 'A' + 10;
        return -1;
    };
    std::string result;
    for (size_t i = 0; i < url.size(); ++i) {
        if (url[i] == '%' && i + 2 < url.size()) {
            int hi = digit(url[i + 1]), lo = digit(url[i + 2]);
            if (hi >= 0 && lo >= 0) {
                if (!hi && !lo) throw std::runtime_error("路径包含无效字符。");
                result += static_cast<char>(hi * 16 + lo);
                i += 2;
                continue;
            }
        }
        result += url[i];
    }
    return result;
}

std::string url_path(std::string_view path) {
    constexpr char hex[] = "0123456789ABCDEF";
    std::string result;
    for (unsigned char ch : path) {
        if (ch == '/' || ch == '-' || ch == '.' || ch == '_' || ch == '~' ||
            (ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z')) {
            result += static_cast<char>(ch);
        } else {
            result += '%'; result += hex[ch >> 4]; result += hex[ch & 15];
        }
    }
    return result;
}

[[noreturn]] void fail_win(std::string_view operation, DWORD error) {
    wchar_t message[512]{};
    FormatMessageW(FORMAT_MESSAGE_FROM_SYSTEM | FORMAT_MESSAGE_IGNORE_INSERTS, nullptr, error, 0, message, 512, nullptr);
    std::wstring details(message);
    while (!details.empty() && (details.back() == L'\r' || details.back() == L'\n' || details.back() == L' ')) details.pop_back();
    throw std::runtime_error(std::string(operation) + "失败。" + (details.empty() ? std::to_string(error) : utf8(details)));
}

std::string read_file(const fs::path& path, const FilePrefix& preview) {
    Handle file(CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                            nullptr, OPEN_EXISTING, FILE_FLAG_SEQUENTIAL_SCAN, nullptr));
    if (!file) fail_win("读取文件");
    std::string data;
    LARGE_INTEGER size{};
    if (GetFileSizeEx(file,&size) && size.QuadPart > 0)
        data.reserve(static_cast<size_t>(std::min<LONGLONG>(size.QuadPart,16 << 20)));
    std::array<char,65536> buffer;
    DWORD count = 0;
    do {
        if (!ReadFile(file, buffer.data(), static_cast<DWORD>(buffer.size()), &count, nullptr)) fail_win("读取文件");
        if (preview && data.empty() && count && size.QuadPart > 128 * 1024) preview({buffer.data(),count});
        data.append(buffer.data(), count);
    } while (count);
    return data;
}

void write_all(HANDLE stream, std::string_view bytes) {
    while (!bytes.empty()) {
        DWORD limit = static_cast<DWORD>(std::min<size_t>(bytes.size(), 1 << 20)), count = 0;
        if (!WriteFile(stream, bytes.data(), limit, &count, nullptr) || !count) fail_win("写入文件");
        bytes.remove_prefix(count);
    }
}

void atomic_write(const fs::path& path, std::string_view bytes, bool replace) {
    auto temp = path.parent_path() / wide(".zhijian-notes-" + unique_id() + ".tmp");
    try {
        {
            Handle file(CreateFileW(temp.c_str(), GENERIC_WRITE, 0, nullptr, CREATE_NEW, FILE_ATTRIBUTE_NORMAL, nullptr));
            if (!file) fail_win("创建临时文件");
            write_all(file, bytes);
            if (!FlushFileBuffers(file)) fail_win("保存文件");
        }
        if (replace) {
            if (!ReplaceFileW(path.c_str(), temp.c_str(), nullptr, REPLACEFILE_IGNORE_MERGE_ERRORS, nullptr, nullptr))
                fail_win("替换文件");
        } else if (!MoveFileExW(temp.c_str(), path.c_str(), MOVEFILE_WRITE_THROUGH)) {
            fail_win("保存文件");
        }
    } catch (...) {
        DeleteFileW(temp.c_str());
        throw;
    }
}

std::string parent_key(std::string_view key) {
    size_t slash = key.rfind('/');
    return slash == std::string_view::npos ? std::string{} : std::string(key.substr(0, slash));
}
std::string leaf_key(std::string_view key) {
    size_t slash = key.rfind('/');
    return std::string(slash == std::string_view::npos ? key : key.substr(slash + 1));
}
bool key_within(std::string_view folder, std::string_view key) {
    if (folder.empty()) return true;
    auto parent = wide(folder), path = wide(key);
    if (path.size() < parent.size() || (path.size() > parent.size() && path[parent.size()] != L'/')) return false;
    return folded(parent) == folded(std::wstring_view(path).substr(0,parent.size()));
}

std::string normalize_text(std::string_view text) {
    auto at = text.find('\r');
    if (at == std::string_view::npos) return std::string(text);
    std::string normalized;
    normalized.reserve(text.size());
    do {
        normalized.append(text.substr(0,at));
        normalized += '\n';
        text.remove_prefix(at+1);
        if (text.starts_with('\n')) text.remove_prefix(1);
        at = text.find('\r');
    } while (at != std::string_view::npos);
    normalized.append(text);
    return normalized;
}

TextFile TextFile::decode(std::string_view bytes) {
    TextFile file;
    auto content = bytes;
    std::string decoded;
    if (bytes.starts_with("\xEF\xBB\xBF")) {
        file.encoding = Encoding::Utf8Bom;
        content.remove_prefix(3);
    }
    if (bytes.starts_with("\xFF\xFE") || bytes.starts_with("\xFE\xFF")) {
        bool big = bytes[0] == static_cast<char>(0xFE);
        file.encoding = big ? Encoding::Utf16BE : Encoding::Utf16LE;
        if (bytes.size() % 2) throw std::runtime_error("UTF-16 文件编码异常。");
        auto value = [&](size_t i) { return static_cast<unsigned char>(bytes[i]); };
        std::wstring chars;
        chars.reserve((bytes.size()-2)/2);
        for (size_t i = 2; i < bytes.size(); i += 2)
            chars += static_cast<wchar_t>(value(i + (big ? 1 : 0)) | (value(i + (big ? 0 : 1)) << 8));
        decoded = utf8(chars);
        content = decoded;
    } else {
        if (content.size() > INT_MAX) throw std::runtime_error("文本过大。");
        if (!content.empty() && !MultiByteToWideChar(CP_UTF8,MB_ERR_INVALID_CHARS,content.data(),
                                                    static_cast<int>(content.size()),nullptr,0)) {
            if (file.encoding == Encoding::Utf8Bom) throw std::runtime_error("文件编码异常，无法完整读取。");
            file.encoding = Encoding::Gb18030;
            decoded = utf8(zb::decode(content,54936));
            content = decoded;
        }
    }
    if (content.find('\0') != std::string_view::npos) throw std::runtime_error("文件包含二进制内容，无法作为 Markdown 打开。");
    const auto newline = content.find_first_of("\r\n");
    if (newline != std::string_view::npos && content[newline] == '\r')
        file.eol = content.substr(newline,content.substr(newline).starts_with("\r\n") ? 2 : 1);
    if (!decoded.empty() && decoded.find('\r') == std::string::npos) file.body = std::move(decoded);
    else file.body = normalize_text(content);
    return file;
}

std::string TextFile::encode(std::string_view body) const {
    if (body.find('\0') != body.npos) throw std::runtime_error("笔记文本包含无效字符。");
    std::string normalized;
    if (body.find('\r') != body.npos) {
        normalized = normalize_text(body);
        body = normalized;
    }
    if (encoding == Encoding::Utf8 && eol == "\n") return std::string(body);
    std::string text;
    text.reserve(body.size() + 3 + (eol.size() == 2 ? std::count(body.begin(),body.end(),'\n') : 0));
    if (encoding == Encoding::Utf8Bom) text += "\xEF\xBB\xBF";
    if (eol != "\n") {
        for (auto pos = body.find('\n'); pos != body.npos; pos = body.find('\n')) {
            text.append(body.substr(0,pos));
            text += eol;
            body.remove_prefix(pos+1);
        }
    }
    text.append(body);
    if (encoding == Encoding::Utf8 || encoding == Encoding::Utf8Bom) return text;
    auto chars = wide(text);
    if (encoding == Encoding::Gb18030) return zb::encode(chars, 54936);
    bool big = encoding == Encoding::Utf16BE;
    std::string result = big ? "\xFE\xFF" : "\xFF\xFE";
    result.reserve(2 + chars.size()*2);
    for (auto ch : chars) {
        result += static_cast<char>(big ? ch >> 8 : ch & 255);
        result += static_cast<char>(big ? ch & 255 : ch >> 8);
    }
    return result;
}

const char* TextFile::encoding_name() const {
    switch (encoding) {
        case Encoding::Utf16LE: return "UTF-16";
        case Encoding::Utf16BE: return "UTF-16BE";
        case Encoding::Gb18030: return "GB18030";
        default: return "UTF-8";
    }
}
}
