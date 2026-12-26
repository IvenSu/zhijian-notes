#include "notebook.hpp"
#include <shlwapi.h>
#include <algorithm>
#include <unordered_map>
#include <unordered_set>

namespace zb {
namespace {
constexpr wchar_t attachment[] = L"attachments";
constexpr wchar_t attachment_marker[] = L".zhijian-notes-attachments";
constexpr std::wstring_view old_attachment_markers[] = {L".zhibai-attachments",L".知白附件",L".简笺附件"};
constexpr wchar_t legacy_attachment[] = L"附件";
constexpr wchar_t staging_prefix[] = L".zhijian-notes-import-";
constexpr wchar_t trash_folder[] = L"trash";
constexpr wchar_t legacy_trash_folder[] = L"已删除笔记";
constexpr wchar_t trash_manifest[] = L"original-location.json";

struct Lock {
    HANDLE mutex;
    explicit Lock(HANDLE h) : mutex(h) {
        DWORD result = WaitForSingleObject(mutex, 8000);
        if (result != WAIT_OBJECT_0 && result != WAIT_ABANDONED) throw std::runtime_error("笔记库正忙，请稍后重试。");
    }
    ~Lock() { ReleaseMutex(mutex); }
};

struct Entry {
    fs::path path;
    FILETIME created, modified;
    bool directory, empty;
    bool folder() const { return directory; }
};

bool markdown_name(std::wstring_view name) {
    auto dot = name.rfind(L'.');
    if (dot == 0 || dot == name.npos) return false;
    auto ext = name.substr(dot);
    return (ext.size() == 3 && folded(ext) == L".MD") ||
           (ext.size() == 9 && folded(ext) == L".MARKDOWN");
}

bool generated_image(const fs::path& path);
bool old_attachment_marker(std::wstring_view filename);
enum class Scan { All, Catalog, Attachments };
std::vector<Entry> entries(const fs::path& path, Scan scan = Scan::All) {
    WIN32_FIND_DATAW info{};
    HANDLE find = FindFirstFileExW((path / L"*").c_str(), FindExInfoBasic, &info, FindExSearchNameMatch, nullptr, 0);
    if (find == INVALID_HANDLE_VALUE) {
        if (GetLastError() == ERROR_FILE_NOT_FOUND) return {};
        fail_win("读取文件夹");
    }
    struct Search { HANDLE value; ~Search() { FindClose(value); } } search{find};
    std::vector<Entry> result;
    bool hasGeneratedImage = false;
    do {
        std::wstring_view name(info.cFileName);
        if (name == L"." || name == L".." || (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) continue;
        const bool folder = (info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != 0;
        if (!folder && scan != Scan::All && !markdown_name(name)) {
            // One generated image suffices to identify an attachment folder.
            if (scan != Scan::Attachments) continue;
            if (name != attachment_marker && !old_attachment_marker(name)) {
                if (hasGeneratedImage || !generated_image(info.cFileName)) continue;
                hasGeneratedImage = true;
            }
        }
        result.push_back({path / info.cFileName,info.ftCreationTime,info.ftLastWriteTime,
                          folder,!info.nFileSizeHigh && !info.nFileSizeLow});
    } while (FindNextFileW(find, &info));
    if (GetLastError() != ERROR_NO_MORE_FILES) fail_win("读取文件夹");
    return result;
}

void reject_link(const fs::path& path) {
    DWORD flags = GetFileAttributesW(path.c_str());
    if (flags != INVALID_FILE_ATTRIBUTES && (flags & FILE_ATTRIBUTE_REPARSE_POINT))
        throw std::runtime_error("笔记库中的链接路径不能作为笔记或文件夹使用。");
}

bool generated_id(std::wstring_view value) {
    return value.size() == 32 && std::ranges::all_of(value, [](wchar_t ch) {
        return (ch >= L'0' && ch <= L'9') || (ch >= L'a' && ch <= L'f') || (ch >= L'A' && ch <= L'F');
    });
}

bool staging(std::wstring_view name) {
    constexpr std::wstring_view prefixes[] = {staging_prefix,L".zhibai-import-",L".知白导入-",L".简笺导入-"};
    for (auto prefix : prefixes) {
        if (name.starts_with(prefix)) return generated_id(name.substr(prefix.size()));
    }
    return false;
}

bool reserved_name(std::wstring_view name) {
    const auto stem = folded(name.substr(0,name.find(L'.')));
    constexpr std::wstring_view devices[] = {L"CON",L"PRN",L"AUX",L"NUL",L"CONIN$",L"CONOUT$"};
    if (std::ranges::find(devices,stem) != std::end(devices)) return true;
    return stem.size() == 4 && (stem.starts_with(L"COM") || stem.starts_with(L"LPT")) &&
           std::wstring_view(L"123456789¹²³").find(stem.back()) != std::wstring_view::npos;
}

void check_name(const std::wstring& name) {
    if (name.empty() || name.back() == L' ' || name.back() == L'.' ||
        name.find_first_of(L"<>:\"/\\|?*") != std::wstring::npos ||
        std::ranges::any_of(name, [](wchar_t c) { return c < 32; }) || reserved_name(name) || staging(name))
        throw std::runtime_error("名称无效，请使用 Windows 文件名。");
}

bool image_file(const fs::path& path) {
    const auto ext = folded(path.extension().native());
    return ext == L".PNG" || ext == L".JPG" || ext == L".JPEG" || ext == L".GIF" || ext == L".WEBP" || ext == L".BMP" || ext == L".SVG";
}

bool generated_image(const fs::path& path) {
    const auto ext = folded(path.extension().native());
    if (ext != L".PNG" && ext != L".JPG") return false;
    const auto stem = folded(path.stem().native());
    auto separator = stem.find(L'-');
    if (separator == std::wstring::npos) return false;
    auto prefix = std::wstring_view(stem).substr(0,separator);
    return (prefix == L"IMAGE" || prefix == L"图片") && generated_id(std::wstring_view(stem).substr(separator+1));
}

bool attachment_directory(std::wstring_view name) {
    return name == legacy_attachment || folded(name) == L"ATTACHMENTS";
}

bool old_attachment_marker(std::wstring_view filename) {
    return std::ranges::find(old_attachment_markers,filename) != std::end(old_attachment_markers);
}

bool empty_marker(const Entry& entry) {
    return !entry.folder() && entry.empty;
}

void create_attachment_marker(const fs::path& folder) {
    Handle marker(CreateFileW((folder / attachment_marker).c_str(),GENERIC_WRITE,0,nullptr,CREATE_NEW,
                             FILE_ATTRIBUTE_HIDDEN,nullptr));
    if (!marker && GetLastError() != ERROR_FILE_EXISTS) fail_win("创建附件标记");
}

void migrate_attachment_markers(const fs::path& folder, const std::vector<Entry>& files) {
    if (!attachment_directory(folder.filename().native())) return;
    const auto marker = folder / attachment_marker;
    bool has_marker = std::ranges::any_of(files, [](const Entry& entry) {
        return entry.path.filename() == attachment_marker && empty_marker(entry);
    });
    for (const auto& entry : files) {
        if (!old_attachment_marker(entry.path.filename().native()) || !empty_marker(entry)) continue;
        Handle original(CreateFileW(entry.path.c_str(),DELETE | FILE_READ_ATTRIBUTES,FILE_SHARE_READ | FILE_SHARE_DELETE,
                                    nullptr,OPEN_EXISTING,FILE_FLAG_OPEN_REPARSE_POINT,nullptr));
        BY_HANDLE_FILE_INFORMATION info{};
        if (!original || !GetFileInformationByHandle(original,&info) || info.nFileSizeHigh || info.nFileSizeLow ||
            (info.dwFileAttributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT))) continue;
        if (has_marker) {
            FILE_DISPOSITION_INFO removal{TRUE};
            SetFileInformationByHandle(original,FileDispositionInfo,&removal,sizeof(removal));
        } else has_marker = MoveFileExW(entry.path.c_str(),marker.c_str(),0) != FALSE;
    }
    if (has_marker) {
        WIN32_FILE_ATTRIBUTE_DATA attrs{};
        if (GetFileAttributesExW(marker.c_str(),GetFileExInfoStandard,&attrs) && !attrs.nFileSizeHigh && !attrs.nFileSizeLow &&
            !(attrs.dwFileAttributes & (FILE_ATTRIBUTE_HIDDEN | FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT)))
            SetFileAttributesW(marker.c_str(),(attrs.dwFileAttributes & ~FILE_ATTRIBUTE_NORMAL) | FILE_ATTRIBUTE_HIDDEN);
    }
}

bool asset_folder(const fs::path& path, const std::vector<Entry>& files) {
    const auto name = path.filename().native();
    if (attachment_directory(name)) {
        return std::ranges::any_of(files, [](const Entry& item) {
            auto filename = item.path.filename().native();
            return filename == attachment_marker || old_attachment_marker(filename) || generated_image(item.path);
        });
    }
    auto upper = folded(name);
    size_t suffix = upper.ends_with(L".ASSETS") ? 7 : upper.ends_with(L"_FILES") ? 6 : 0;
    if (!suffix || name.size() <= suffix) return false;
    auto stem = name.substr(0, name.size() - suffix);
    return fs::is_regular_file(path.parent_path() / (stem + L".md")) ||
           fs::is_regular_file(path.parent_path() / (stem + L".markdown"));
}

fs::path available(const fs::path& folder, std::wstring title, const std::wstring& ext, const fs::path& current = {}) {
    auto path = folder / (title + ext);
    for (unsigned i = 2; !equal_path(path,current) && fs::exists(path); ++i)
        path = folder / (title + L" (" + std::to_wstring(i) + L")" + ext);
    return path;
}

uint64_t ticks(FILETIME time) { return (uint64_t(time.dwHighDateTime) << 32) | time.dwLowDateTime; }
int64_t epoch(FILETIME time) { return static_cast<int64_t>(ticks(time) / 10000) - 11644473600000LL; }

Json info(const fs::path& path, const std::string& key, FILETIME created, FILETIME modified) {
    return {{"key", key}, {"folder", parent_key(key)}, {"title", utf8(path.stem().native())},
            {"created", epoch(created)}, {"modified", epoch(modified)}};
}

bool trash_id(std::string_view id) {
    return id.size() == 32 && std::ranges::all_of(id, [](char ch) {
        return (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
    });
}

fs::path original_note_path(const std::string& key) {
    if (key.empty() || key.front() == '/' || key.back() == '/' || key.find("//") != std::string::npos)
        throw std::runtime_error("回收站记录中的笔记路径无效。");
    fs::path path;
    std::string_view rest(key);
    while (!rest.empty()) {
        const auto end = rest.find('/');
        auto part = wide(rest.substr(0,end));
        check_name(part);
        path /= part;
        if (end == std::string_view::npos) break;
        rest.remove_prefix(end+1);
    }
    if (!Notebook::supports(path)) throw std::runtime_error("回收站记录的文档类型无效。");
    return path;
}

struct TrashedNote {
    std::string id, key;
    fs::path library, original, archive, manifest, payload;
    int64_t deleted;
};

fs::path checked_trash_root(const fs::path& app, bool legacy) {
    auto data = data_folder(app);
    reject_link(data);
    auto root = data / (legacy ? legacy_trash_folder : trash_folder);
    reject_link(root);
    return root;
}

TrashedNote trashed_note(const fs::path& app, const std::string& id) {
    std::string_view identifier(id);
    const bool legacy = identifier.starts_with("legacy:");
    if (legacy) identifier.remove_prefix(7);
    if (!trash_id(identifier)) throw std::runtime_error("回收站记录无效。");
    auto archive = checked_trash_root(app,legacy) / wide(identifier);
    reject_link(archive);
    WIN32_FILE_ATTRIBUTE_DATA info{};
    if (!GetFileAttributesExW(archive.c_str(),GetFileExInfoStandard,&info) ||
        !(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY))
        throw std::runtime_error("回收站中的笔记已不存在。");
    auto manifest = archive / trash_manifest;
    reject_link(manifest);
    if (!fs::is_regular_file(manifest)) {
        manifest = archive / L"原位置.json";
        reject_link(manifest);
    }
    auto record = Json::parse(read_file(manifest),nullptr,false);
    if (!record.is_object()) throw std::runtime_error("回收站记录无法读取。");
    auto key = text_field(record,"key");
    auto original = original_note_path(key);
    auto address = text_field(record,"library");
    if (address.find('\0') != std::string::npos || !fs::path(wide(address)).is_absolute())
        throw std::runtime_error("回收站记录中的笔记库路径无效。");
    auto library = absolute_path(wide(address));
    if (record.value("defaultLibrary",false) ||
        ((equal_path(library,app / L"笔记") || equal_path(library,app.parent_path() / L"笔记")) &&
         !fs::is_directory(library)))
        library = default_library(app);
    auto payload = archive / (L"note" + original.extension().native());
    reject_link(payload);
    if (!fs::is_regular_file(payload)) {
        payload = archive / original.filename();
        reject_link(payload);
        if (!fs::is_regular_file(payload)) throw std::runtime_error("回收站中的笔记已不存在。");
    }
    return {id,std::move(key),std::move(library),std::move(original),std::move(archive),
            std::move(manifest),std::move(payload),epoch(info.ftCreationTime)};
}

void remove_recycle_file(const fs::path& path) {
    const DWORD attributes = GetFileAttributesW(path.c_str());
    if (attributes == INVALID_FILE_ATTRIBUTES) fail_win("移除回收站文件");
    if (attributes & (FILE_ATTRIBUTE_DIRECTORY | FILE_ATTRIBUTE_REPARSE_POINT))
        throw std::runtime_error("回收站文件路径无效。");
    const bool readonly = (attributes & FILE_ATTRIBUTE_READONLY) != 0;
    const DWORD writable = attributes & ~FILE_ATTRIBUTE_READONLY;
    if (readonly && !SetFileAttributesW(path.c_str(),writable ? writable : FILE_ATTRIBUTE_NORMAL))
        fail_win("更新回收站文件属性");
    if (!DeleteFileW(path.c_str())) {
        const auto error = GetLastError();
        if (readonly) SetFileAttributesW(path.c_str(),attributes);
        fail_win("移除回收站文件",error);
    }
}

void restore_recycle_file(const fs::path& source, const fs::path& target) {
    if (MoveFileExW(source.c_str(),target.c_str(),MOVEFILE_WRITE_THROUGH)) return;
    const auto code = GetLastError();
    if (code != ERROR_NOT_SAME_DEVICE) fail_win("恢复笔记",code);
    if (!CopyFileW(source.c_str(),target.c_str(),TRUE)) fail_win("复制要恢复的笔记");
    try { remove_recycle_file(source); }
    catch (const std::exception&) {
        try { if (read_file(target) == read_file(source)) remove_recycle_file(target); }
        catch (const std::exception&) { throw std::runtime_error("笔记副本已写入原文件夹，回收站记录仍保留。"); }
        throw;
    }
}

struct Child {
    std::string key;
    std::wstring name;
    uint64_t created, modified;
    bool folder;
};

bool same_key(std::string_view one, std::string_view two) { return folded(wide(one)) == folded(wide(two)); }

const Json& manual_keys(const Json& order) {
    if (order.is_array()) return order;
    static const auto empty = Json::array();
    auto keys = order.find("manual");
    return keys != order.end() && keys->is_array() ? *keys : empty;
}

std::string sort_field(const Json& order) {
    auto field = order.find("by");
    if (field == order.end() || !field->is_string()) return {};
    auto by = field->get<std::string>();
    return by == "created" || by == "modified" || by == "name" ? by : std::string{};
}

bool sort_descending(const Json& order) {
    auto field = order.find("descending");
    return field != order.end() && field->is_boolean() && field->get<bool>();
}

Json with_manual_keys(const Json& order, Json keys) {
    if (!order.is_object()) return keys;
    auto updated = order;
    updated["manual"] = std::move(keys);
    return updated;
}

void apply_order(std::vector<Child>& children, const Json& order) {
    const auto by = sort_field(order);
    const bool descending = by.empty() || sort_descending(order);
    std::ranges::sort(children, [&](const Child& a, const Child& b) {
        if (a.folder != b.folder) return a.folder;
        if (by == "name") {
            const int name_order = StrCmpLogicalW(a.name.c_str(),b.name.c_str());
            if (name_order != 0) return descending ? name_order > 0 : name_order < 0;
        } else {
            const auto first = by == "modified" ? a.modified : a.created;
            const auto second = by == "modified" ? b.modified : b.created;
            if (first != second) return descending ? first > second : first < second;
        }
        return a.key < b.key;
    });
    const auto& keys = manual_keys(order);
    if (!by.empty() || keys.empty()) return;
    std::unordered_map<std::wstring, size_t> position;
    for (size_t i = 0; i < children.size(); ++i) position[folded(wide(children[i].key))] = i;
    std::vector<Child> manual, folders, notes;
    manual.reserve(children.size());
    for (const auto& key : keys) {
        if (!key.is_string()) continue;
        auto it = position.find(folded(wide(key.get<std::string>())));
        if (it != position.end()) { manual.push_back(children[it->second]); position.erase(it); }
    }
    if (manual.empty()) return;
    for (const auto& item : children) {
        if (position.contains(folded(wide(item.key)))) (item.folder ? folders : notes).push_back(item);
    }
    auto first_note = std::ranges::find_if(manual, [](const Child& item) { return !item.folder; });
    manual.insert(first_note, notes.begin(), notes.end());
    auto first_folder = std::ranges::find_if(manual, [](const Child& item) { return item.folder; });
    manual.insert(first_folder == manual.end() ? manual.begin() : first_folder, folders.begin(), folders.end());
    children = std::move(manual);
}

std::string substitute_key(const std::string& key, const std::string& old, const std::string& fresh) {
    if (!old.empty() && key_within(old, key)) {
        auto raw = wide(key);
        return fresh + utf8(std::wstring_view(raw).substr(wide(old).size()));
    }
    return key;
}

Json relocate_order(const Json& order, const std::string& old, const std::string& fresh) {
    Json result = Json::object();
    for (const auto& [parent, existing] : order.items()) {
        if (!existing.is_array() && !existing.is_object()) continue;
        auto moved_parent = substitute_key(parent, old, fresh);
        auto keys = Json::array();
        for (const auto& entry : manual_keys(existing)) {
            if (!entry.is_string()) continue;
            auto key = substitute_key(entry.get<std::string>(), old, fresh);
            if (same_key(parent_key(key), moved_parent)) keys.push_back(key);
        }
        result[moved_parent] = with_manual_keys(existing,std::move(keys));
    }
    return result;
}

Json erase_order(const Json& order, const std::string& removed) {
    Json result = Json::object();
    for (const auto& [parent, existing] : order.items()) {
        if (key_within(removed,parent)) continue;
        Json group = Json::array();
        for (const auto& child : manual_keys(existing))
            if (child.is_string() && !key_within(removed,child.get<std::string>())) group.push_back(child);
        if (!group.empty() || existing.is_object()) result[parent] = with_manual_keys(existing,std::move(group));
    }
    return result;
}

// The editor provides parsed spans. The headless service also handles ordinary inline image links.
Json inline_images(std::string_view body) {
    Json links = Json::array();
    auto source = wide(body);
    wchar_t fence = 0;
    size_t fence_length = 0;
    bool math = false, comment = false;
    for (size_t start = 0; start < source.size();) {
        auto line_end = source.find(L'\n',start);
        if (line_end == std::wstring::npos) line_end = source.size();
        std::wstring_view line(source.data()+start,line_end-start);
        size_t first = line.find_first_not_of(L' ');
        if (first != std::wstring::npos && first < 4 && !comment) {
            auto token = line[first];
            size_t end = first;
            while (end < line.size() && line[end] == token) ++end;
            if ((token == L'~' || token == L'\x60') && end-first >= 3 &&
                (!fence || (fence == token && end-first >= fence_length && line.find_first_not_of(L" \t",end) == std::wstring::npos))) {
                if (fence) fence = 0; else { fence = token; fence_length = end-first; }
                start = line_end+1;
                continue;
            }
            if (!fence && line.substr(first,2) == L"$$" && line.find_first_not_of(L" \t",first+2) == std::wstring::npos) {
                math = !math; start = line_end+1; continue;
            }
        }
        if (fence || math || first == std::wstring::npos || first >= 4 || line.starts_with(L"\t")) {
            start = line_end+1;
            continue;
        }
        for (size_t i = first; i < line.size(); ++i) {
            if (comment) {
                auto close = line.find(L"-->",i);
                if (close == std::wstring::npos) break;
                comment = false; i = close+2; continue;
            }
            if (line.substr(i,4) == L"<!--") { comment = true; i += 3; continue; }
            if (line[i] == L'\\') { ++i; continue; }
            if (line[i] == L'\x60') {
                while (i + 1 < line.size() && line[i+1] == L'\x60') ++i;
                auto close = line.find(L'\x60',i+1);
                if (close == std::wstring::npos) break;
                i = close; while (i + 1 < line.size() && line[i+1] == L'\x60') ++i;
                continue;
            }
            if (line.substr(i,2) != L"![") continue;
            auto label = line.find(L"](",i+2);
            if (label == std::wstring::npos) continue;
            auto at = line.find_first_not_of(L" \t",label+2);
            if (at == std::wstring::npos) continue;
            bool angle = line[at] == L'<';
            if (angle) ++at;
            size_t end = at;
            int nested = 0;
            std::wstring target;
            for (; end < line.size(); ++end) {
                auto ch = line[end];
                if (angle && ch == L'>') break;
                if (!angle && (ch == L' ' || ch == L'\t' || (ch == L')' && !nested))) break;
                if (ch == L'\\' && end + 1 < line.size()) { target += line[++end]; continue; }
                if (!angle && ch == L'(') ++nested;
                if (!angle && ch == L')') --nested;
                target += ch;
            }
            if (end == line.size() || nested || target.empty() || target.starts_with(L"/") || target.starts_with(L"\\") ||
                line.find(L')',end) == std::wstring::npos) continue;
            links.push_back({{"start",start+at},{"end",start+end},{"url",utf8(target)}});
            i = end;
        }
        start = line_end+1;
    }
    return links;
}

void rename_path(const fs::path& from, const fs::path& to) {
    if (!MoveFileExW(from.c_str(), to.c_str(), MOVEFILE_WRITE_THROUGH)) fail_win("移动文件");
}

void check_version(std::string_view bytes, const std::string& version) {
    if (version.empty() || fingerprint(bytes) != version)
        throw std::runtime_error("笔记版本已变化，请重新读取后再操作。");
}
}

fs::path data_folder(const fs::path& app) { return app / L"data"; }
fs::path default_library(const fs::path& app) { return app / L"notes"; }
fs::path library_preference(const fs::path& app) { return data_folder(app) / L"library-path.txt"; }
fs::path preferred_library(const fs::path& app) {
    auto setting = library_preference(app);
    if (!fs::exists(setting)) return default_library(app);
    auto value = TextFile::decode(read_file(setting)).body;
    value.erase(value.find_last_not_of("\n") + 1);
    if (value.empty()) throw std::runtime_error("已配置的笔记库路径为空。");
    auto path = fs::path(wide(value));
    return path.is_relative() ? app / path : path;
}
void remember_library(const fs::path& app, const Notebook& book) {
    fs::create_directories(data_folder(app));
    auto setting = library_preference(app);
    const auto path = equal_path(book.folder(),default_library(app)) ? default_library(app).filename() : book.folder();
    atomic_write(setting, utf8(path.native()), fs::exists(setting));
}

Notebook::Notebook(const fs::path& app, const fs::path& directory, bool create)
    : app_(app), root_(absolute_path(directory)),
      order_(data_folder(app) / (equal_path(root_,default_library(app)) ? L"note-order.json" :
             wide("note-order-" + fingerprint(utf8(folded(root_.native()))) + ".json"))),
      // A desktop upgrade can share the library with a still-running older MCP process.
      mutex_(CreateMutexW(nullptr, FALSE, wide("Local\\JianJian.Write." + fingerprint(utf8(folded(root_.native())))).c_str())) {
    if (!mutex_) fail_win("打开笔记库");
    if (create) fs::create_directories(root_);
    if (!fs::is_directory(root_)) throw std::runtime_error("找不到笔记库：" + utf8(root_.native()));
    reject_link(root_);
}

bool Notebook::supports(const fs::path& path) {
    return markdown_name(path.filename().native());
}

std::string Notebook::key_of(const fs::path& path) const {
    fs::path relative;
    auto part = path.begin();
    for (const auto& base : root_) {
        if (part == path.end() || !equal_path(*part, base)) throw std::runtime_error("文件位于笔记库以外。");
        ++part;
    }
    for (; part != path.end(); ++part) relative /= *part;
    return utf8(relative.generic_wstring());
}

fs::path Notebook::directory(const std::string& key) const {
    fs::path path = root_;
    reject_link(path);
    std::string_view rest = key;
    if (!rest.empty() && rest.back() == '/') throw std::runtime_error("文件夹路径无效。");
    while (!rest.empty()) {
        auto end = rest.find('/');
        auto part = wide(rest.substr(0, end));
        check_name(part);
        path /= part;
        reject_link(path);
        if (!fs::is_directory(path)) throw std::runtime_error("笔记文件夹已不存在。");
        if (end == std::string_view::npos) break;
        rest.remove_prefix(end + 1);
    }
    return path;
}

fs::path Notebook::note_path(const std::string& key) const {
    if (key.empty() || key.front() == '/') throw std::runtime_error("笔记路径无效。");
    auto name = wide(leaf_key(key));
    check_name(name);
    auto path = directory(parent_key(key)) / name;
    if (!supports(path)) throw std::runtime_error("请选择 Markdown 笔记。");
    reject_link(path);
    return path;
}

Json Notebook::read_order() const {
    if (!fs::exists(order_)) return Json::object();
    reject_link(order_);
    auto data = Json::parse(read_file(order_), nullptr, false);
    if (!data.is_object()) throw std::runtime_error("笔记顺序文件无法读取。");
    return data;
}
void Notebook::write_order(const Json& order) const {
    fs::create_directories(data_folder(app_));
    reject_link(order_);
    atomic_write(order_, order.dump(2), fs::exists(order_));
}

void Notebook::sort_folder(const std::string& parent, const std::string& by) const {
    Lock lock(mutex_);
    if (by != "created" && by != "modified" && by != "name" && by != "manual")
        throw std::runtime_error("笔记排序方式无效。");
    const auto key = key_of(directory(parent));
    auto order = read_order();
    const auto previous = order.value(key,Json::array());
    const auto& manual = manual_keys(previous);
    if (by == "manual") {
        if (!previous.is_object()) return;
        if (manual.empty()) order.erase(key);
        else order[key] = manual;
    } else {
        const auto descending = sort_field(previous) == by && !sort_descending(previous);
        order[key] = {{"by",by},{"descending",descending},{"manual",manual}};
    }
    write_order(order);
}

Json Notebook::index() const {
    Lock lock(mutex_);
    auto order = read_order();
    Json notes = Json::array(), folders = Json::array(), children = Json::object(), sorts = Json::object();
    std::unordered_map<std::string, Json> descriptions;
    std::function<bool(const fs::path&, const std::string&)> collect = [&](const fs::path& path, const std::string& key) {
        const bool attachments = attachment_directory(path.filename().native());
        auto files = entries(path,attachments ? Scan::Attachments : Scan::Catalog);
        migrate_attachment_markers(path,files);
        bool contains_notes = false;
        std::vector<Child> group;
        for (const auto& entry : files) {
            auto filename = entry.path.filename().native();
            if (entry.folder() && staging(filename)) continue;
            if (attachments && !entry.folder() && !markdown_name(filename)) continue;
            auto child = key.empty() ? utf8(filename) : key + "/" + utf8(filename);
            if (entry.folder()) {
                try {
                    if (collect(entry.path, child)) contains_notes = true;
                    if (!children.contains(child)) continue;
                } catch (const std::exception&) { if (!fs::exists(entry.path)) continue; throw; }
            } else {
                descriptions.emplace(child, info(entry.path, child, entry.created, entry.modified));
                contains_notes = true;
            }
            group.push_back({child,std::move(filename),ticks(entry.created),ticks(entry.modified),entry.folder()});
        }
        if (!key.empty() && !contains_notes && asset_folder(path, files)) return false;
        auto scope = order.find(key);
        if (scope == order.end()) apply_order(group,Json());
        else {
            apply_order(group,*scope);
            const auto by = sort_field(*scope);
            if (!by.empty()) sorts[key] = {{"by",by},{"descending",sort_descending(*scope)}};
        }
        auto& list = children[key] = Json::array();
        for (const auto& item : group) list.push_back({{"key",item.key},{"kind",item.folder ? "folder" : "note"}});
        return contains_notes;
    };
    collect(directory(""), "");
    Json visible = Json::object();
    std::function<void(const std::string&)> flatten = [&](const std::string& key) {
        auto& group = children.at(key);
        for (const auto& child : group) {
            auto item = text_field(child,"key");
            if (text_field(child,"kind") == "folder") { folders.push_back(item); flatten(item); }
            else notes.push_back(std::move(descriptions.at(item)));
        }
        visible[key] = std::move(group);
    };
    flatten("");
    return {{"notes",std::move(notes)},{"folders",std::move(folders)},
            {"children",std::move(visible)},{"sorts",std::move(sorts)}};
}

Json Notebook::describe(const fs::path& file, std::string_view bytes, TextFile&& text, bool with_text) const {
    WIN32_FILE_ATTRIBUTE_DATA attrs{};
    if (!GetFileAttributesExW(file.c_str(), GetFileExInfoStandard, &attrs)) fail_win("读取笔记属性");
    Json result = {{"info", info(file, key_of(file), attrs.ftCreationTime, attrs.ftLastWriteTime)},
                   {"version", fingerprint(bytes)}, {"encoding", text.encoding_name()}, {"notice", nullptr}};
    if (with_text) result["text"] = std::move(text.body);
    return result;
}

Json Notebook::open(const std::string& key, const FilePrefix& preview) const {
    Lock lock(mutex_);
    auto path = note_path(key);
    auto bytes = read_file(path,preview);
    return describe(path, bytes, TextFile::decode(bytes), true);
}

std::string Notebook::read_text(const std::string& key) const {
    Lock lock(mutex_);
    return TextFile::decode(read_file(note_path(key))).body;
}

Json Notebook::clone_note(const std::string& key) const {
    Lock lock(mutex_);
    const auto source = note_path(key);
    const auto bytes = read_file(source);
    auto format = TextFile::decode(bytes);
    const auto name = safe_title(utf8(source.stem().native())) + L" (copy)";
    const auto target = available(source.parent_path(),name,source.extension().native());
    atomic_write(target,bytes,false);
    return describe(target,bytes,std::move(format),true);
}

std::wstring Notebook::safe_title(const std::string& title, const std::string& body) {
    auto trim = [](std::wstring& value) {
        auto start = value.find_first_not_of(L" \t\r\n");
        if (start == std::wstring::npos) { value.clear(); return; }
        value = value.substr(start, value.find_last_not_of(L" \t\r\n") - start + 1);
    };
    auto result = wide(title);
    trim(result);
    if (result.empty()) {
        result = wide(body.substr(0, body.find_first_of("\r\n")));
        result.erase(0, result.find_first_not_of(L"#>*- \t"));
        if (result.size() > 32) result.resize(32);
        if (std::ranges::any_of(result, [](wchar_t ch) { return ch > 0x7f; })) result.clear();
    }
    for (auto& ch : result) if (ch < 32 || std::wstring_view(L"<>:\"/\\|?*").find(ch) != std::wstring_view::npos) ch = L' ';
    if (result.size() > 80) result.resize(80);
    while (!result.empty() && (result.back() == L' ' || result.back() == L'.' || (result.back() >= 0xD800 && result.back() <= 0xDBFF)))
        result.pop_back();
    if (result.empty()) result = L"Untitled";
    try { check_name(result); }
    catch (const std::runtime_error&) { result.insert(result.begin(), L'_'); }
    return result;
}

Json Notebook::save(const Json& fields, bool recover) const {
    Lock lock(mutex_);
    auto key = text_field(fields, "key"), title = text_field(fields, "title");
    std::string body = normalize_text(text_field(fields, "text"));
    const bool exact_name = key.empty() && fields.value("exactName",false);
    auto name = exact_name ? wide(title) : safe_title(title,body);
    if (exact_name) check_name(name);
    auto version = text_field(fields, "version");
    fs::path current, parent;
    std::string warning, bytes;
    TextFile format;
    if (!key.empty()) {
        if (recover && !fs::is_directory(root_ / wide(parent_key(key)))) {
            parent = root_;
            warning = "原文件夹已移动或删除，当前编辑已保存为恢复副本。";
        } else {
            current = note_path(key);
            parent = current.parent_path();
            if (fs::is_regular_file(current)) bytes = read_file(current);
            if (!fs::is_regular_file(current) || fingerprint(bytes) != version) {
                if (!recover) throw std::runtime_error("笔记版本已变化，请重新读取后再操作。");
                current.clear(); bytes.clear();
                warning = "原笔记已在外部更新，当前编辑已保存为恢复副本。";
            }
        }
    } else {
        parent = directory(text_field(fields, "folder"));
    }
    if (!warning.empty()) name = L"Recovered Note";
    if (!current.empty()) {
        format = TextFile::decode(bytes);
        if (utf8(current.stem().native()) == title) name = current.stem().native();
    }
    auto extension = current.empty() ? L".md" : current.extension().native();
    auto target = exact_name ? parent / (name + extension) : available(parent,name,extension,current);
    if (exact_name && fs::exists(target)) throw std::runtime_error("此位置已有同名笔记。");
    bool changed = current.empty() || body != format.body;
    if (changed) bytes = format.encode(body);
    if (current.empty()) atomic_write(target, bytes, false);
    else {
        if (changed) atomic_write(current, bytes, true);
        if (current != target) {
            try {
                auto order = read_order();
                auto updated = relocate_order(order, key_of(current), key_of(target));
                rename_path(current, target);
                if (updated != order) {
                    try { write_order(updated); }
                    catch (...) { rename_path(target,current); throw; }
                }
            } catch (const std::exception&) { target = current; warning = "正文已保存，重命名未完成。"; }
        }
    }
    auto result = describe(target, bytes, std::move(format), false);
    if (!warning.empty()) result["notice"] = warning;
    return result;
}

std::string Notebook::create_folder(const std::string& parent, const std::string& name) const {
    Lock lock(mutex_);
    auto leaf = wide(name);
    check_name(leaf);
    auto path = directory(parent) / leaf;
    if (!CreateDirectoryW(path.c_str(), nullptr)) fail_win("创建文件夹");
    return key_of(path);
}

void Notebook::remove_folder(const std::string& key) const {
    Lock lock(mutex_);
    if (key.empty()) throw std::runtime_error("不能删除笔记库根目录。");
    auto path = directory(key);
    auto order = read_order(), updated = erase_order(order,key);
    if (updated != order) write_order(updated);
    if (!RemoveDirectoryW(path.c_str())) {
        DWORD result = GetLastError();
        if (updated != order) write_order(order);
        fail_win("删除空文件夹",result);
    }
}

Json Notebook::move(const Json& fields) const {
    Lock lock(mutex_);
    auto key = text_field(fields,"key"), folder = text_field(fields,"folder");
    auto anchor = text_field(fields,"anchor"), position = text_field(fields,"position");
    auto kind = text_field(fields,"kind");
    if (key.empty() || (kind != "folder" && kind != "note")) throw std::runtime_error("移动的项目无效。");
    bool is_folder = kind == "folder";
    auto source = is_folder ? directory(key) : note_path(key);
    key = key_of(source);
    auto destination = directory(folder);
    folder = key_of(destination);
    if (is_folder && inside_path(source,destination)) throw std::runtime_error("不能将文件夹移入自身或子文件夹。");
    auto target = destination / source.filename();
    const bool renaming = fields.contains("title");
    if (renaming) {
        auto title = wide(text_field(fields,"title"));
        check_name(title);
        target = destination / (is_folder ? title : title + source.extension().native());
    }
    if (!equal_path(source,target)) {
        if (!is_folder && !renaming) target = available(destination,source.stem().native(),source.extension().native());
        else if (fs::exists(target)) throw std::runtime_error("目标位置已有同名文件或文件夹。");
    }
    std::string bytes;
    TextFile format;
    if (is_folder) {
        if (source != target && attachment_directory(source.filename().native()) && asset_folder(source,entries(source)))
            throw std::runtime_error("该文件夹包含笔记引用的库附件。");
    } else {
        bytes = read_file(source);
        format = TextFile::decode(bytes);
        auto version = text_field(fields,"version");
        if (!version.empty()) check_version(bytes,version);
    }
    auto fresh = key_of(target);
    auto previous = read_order();
    auto updated = relocate_order(previous,key,fresh);
    if (!position.empty()) {
        if (position != "before" && position != "after" && position != "first" && position != "last")
            throw std::runtime_error("目标顺序无效。");
        const auto tree = index().at("children");
        if (!tree.contains(folder)) throw std::runtime_error("请选择列表中可见的目标文件夹。");
        std::vector<std::string> siblings;
        for (const auto& item : tree.at(folder)) {
            auto sibling = text_field(item,"key");
            if (!same_key(sibling, key)) siblings.push_back(sibling);
        }
        auto insert = siblings.end();
        if (position == "first") insert = siblings.begin();
        else if (position == "before" || position == "after") {
            insert = std::ranges::find_if(siblings, [&](const auto& sibling) { return same_key(sibling,anchor); });
            if (insert == siblings.end()) throw std::runtime_error("排序目标已变化，请重新选择。");
            if (position == "after") ++insert;
        }
        siblings.insert(insert, fresh);
        updated[folder] = siblings;
    }
    std::string new_bytes;
    if (!is_folder && !equal_path(source.parent_path(),target.parent_path())) {
        auto links = fields.contains("images") ? fields.at("images") : inline_images(format.body);
        auto content = rebase_images(format.body,source.parent_path(),target.parent_path(),links);
        if (content != format.body) new_bytes = format.encode(content);
    }
    bool moved = source != target, rebased = false;
    if (moved) rename_path(source,target);
    try {
        if (!new_bytes.empty()) { atomic_write(target,new_bytes,true); rebased = true; }
        if (updated != previous) write_order(updated);
    } catch (...) {
        if (rebased) atomic_write(target,bytes,true);
        if (moved) rename_path(target,source);
        throw;
    }
    if (rebased) { bytes = std::move(new_bytes); format = TextFile::decode(bytes); }
    return {{"key",fresh},{"file",is_folder ? Json() : describe(target,bytes,std::move(format),true)}};
}

Json Notebook::delete_note(const std::string& key, const std::string& version) const {
    Lock lock(mutex_);
    auto path = note_path(key);
    auto bytes = read_file(path);
    check_version(bytes,version);
    auto order = read_order(), updated = erase_order(order,key);
    auto archive = checked_trash_root(app_,false) / wide(unique_id());
    fs::create_directories(archive);
    auto copy = archive / (L"note" + path.extension().native());
    auto manifest = archive / trash_manifest;
    bool ordering_changed = false;
    try {
        atomic_write(manifest, Json{{"library",utf8(root_.native())},{"key",key},
                                    {"defaultLibrary",equal_path(root_,default_library(app_))}}.dump(2), false);
        if (order != updated) { write_order(updated); ordering_changed = true; }
        if (!MoveFileExW(path.c_str(), copy.c_str(), MOVEFILE_COPY_ALLOWED | MOVEFILE_WRITE_THROUGH)) fail_win("移入已删除笔记");
        if (fs::exists(path)) throw std::runtime_error("原文件仍被占用，删除未完成。");
    } catch (...) {
        if (!fs::exists(copy)) { DeleteFileW(manifest.c_str()); RemoveDirectoryW(archive.c_str()); }
        if (ordering_changed && fs::exists(path)) write_order(order);
        throw;
    }
    return {{"key",key},{"recovery_path",utf8(copy.native())}};
}

Json Notebook::list_trash() const {
    std::vector<TrashedNote> records;
    size_t unreadable = 0;
    for (const bool legacy : {false,true}) {
        auto root = checked_trash_root(app_,legacy);
        if (!fs::exists(root)) continue;
        for (const auto& entry : entries(root)) {
            if (!entry.folder()) continue;
            auto id = utf8(entry.path.filename().native());
            if (!trash_id(id)) continue;
            try { records.push_back(trashed_note(app_,legacy ? "legacy:" + id : id)); }
            catch (const std::exception&) { ++unreadable; }
        }
    }
    std::ranges::sort(records,[](const TrashedNote& a, const TrashedNote& b) {
        return a.deleted != b.deleted ? a.deleted > b.deleted : a.id < b.id;
    });
    Json items = Json::array();
    for (const auto& entry : records) {
        items.push_back({{"id",entry.id},{"key",entry.key},{"name",utf8(entry.original.filename().native())},
                         {"location",utf8((entry.library / entry.original.parent_path()).native())},
                         {"deleted",entry.deleted}});
    }
    return {{"items",items},{"unreadable",unreadable}};
}

std::string Notebook::read_trash(const std::string& id) const {
    return TextFile::decode(read_file(trashed_note(app_,id).payload)).body;
}

Json Notebook::change_trash(const Json& ids, bool restore) const {
    if (!ids.is_array() || ids.empty()) throw std::runtime_error("请选择要操作的笔记。");
    std::unordered_set<std::wstring> unique;
    for (const auto& id : ids) {
        if (!id.is_string()) throw std::runtime_error("回收站选择无效。");
        const auto name = id.get<std::string>();
        const auto identifier = name.starts_with("legacy:") ? std::string_view(name).substr(7) : std::string_view(name);
        if (!trash_id(identifier) || !unique.insert(folded(wide(name))).second)
            throw std::runtime_error("回收站选择无效。");
    }

    Json completed = Json::array(), failed = Json::array();
    for (const auto& id : ids) {
        try {
            const auto entry = trashed_note(app_,id.get<std::string>());
            Json result = {{"id",id}};
            if (restore) {
                for (const bool legacy : {false,true})
                    if (inside_path(checked_trash_root(app_,legacy),entry.library))
                        throw std::runtime_error("原笔记库的位置无效。");
                const bool use_default = equal_path(entry.library,default_library(app_));
                Notebook destination(app_,entry.library,use_default);
                Lock lock(destination.mutex_);
                auto parent = destination.folder();
                for (const auto& part : entry.original.parent_path()) {
                    parent /= part;
                    reject_link(parent);
                    fs::create_directory(parent);
                    reject_link(parent);
                }
                auto target = available(parent,entry.original.stem().native(),entry.original.extension().native());
                restore_recycle_file(entry.payload,target);
                if (!equal_path(target.filename(),entry.original.filename()))
                    result["renamed"] = utf8(target.filename().native());
            } else remove_recycle_file(entry.payload);
            DeleteFileW(entry.manifest.c_str());
            RemoveDirectoryW(entry.archive.c_str());
            completed.push_back(std::move(result));
        } catch (const std::exception& error) {
            failed.push_back({{"id",id},{"message",error.what()}});
        }
    }
    return {{"completed",completed},{"failed",failed}};
}

Json Notebook::import_file(const fs::path& source_path, const std::string& folder) const {
    Lock lock(mutex_);
    auto source = absolute_path(source_path);
    if (!supports(source)) throw std::runtime_error("请选择 .md 或 .markdown 文件。");
    if (inside_path(root_, source)) return open(key_of(source));
    auto bytes = read_file(source);
    auto format = TextFile::decode(bytes);
    auto target = available(directory(folder),safe_title(utf8(source.stem().native())),source.extension().native());
    atomic_write(target,bytes,false);
    return describe(target,bytes,std::move(format),true);
}

Json Notebook::import_folder(const fs::path& source_path, const std::string& folder) const {
    auto source = absolute_path(source_path);
    reject_link(source);
    if (!fs::is_directory(source) || inside_path(source,root_))
        throw std::runtime_error("请选择笔记库以外的来源文件夹。");
    auto stage = root_ / (std::wstring(staging_prefix) + wide(unique_id()));
    if (!CreateDirectoryW(stage.c_str(), nullptr)) fail_win("准备导入文件夹");
    try {
        size_t notes = 0;
        std::vector<fs::path> pending{source};
        while (!pending.empty()) {
            auto from = pending.back(); pending.pop_back();
            for (const auto& entry : entries(from)) {
                if (staging(entry.path.filename().native())) continue;
                auto output = stage / entry.path.lexically_relative(source);
                if (entry.folder()) { fs::create_directory(output); pending.push_back(entry.path); }
                else if (supports(entry.path)) {
                    auto bytes = read_file(entry.path);
                    try { (void)TextFile::decode(bytes); }
                    catch (const std::exception&) { throw std::runtime_error("无法导入 Markdown 文件：" + utf8(entry.path.native())); }
                    atomic_write(output,bytes,false); ++notes;
                } else if (empty_marker(entry) && attachment_directory(from.filename().native()) &&
                           (entry.path.filename() == attachment_marker || old_attachment_marker(entry.path.filename().native()))) {
                    create_attachment_marker(output.parent_path());
                } else if (image_file(entry.path)) {
                    if (!CopyFileW(entry.path.c_str(),output.c_str(),TRUE)) fail_win("导入图片");
                }
            }
        }
        Lock lock(mutex_);
        auto target = available(directory(folder), source.has_filename() ? source.filename().native() : L"Imported Notes", L"");
        rename_path(stage,target);
        return {{"folder",key_of(target)},{"notes",notes}};
    } catch (...) {
        std::error_code ignored;
        fs::remove_all(stage,ignored);
        throw;
    }
}

// Shared styles may live next to the document folder. Never follow junctions
// or let a library note read outside its library.
std::string Notebook::preview_style(const std::string& folder, const std::string& relative, bool external) const {
    if (relative.empty() || relative.find_first_of(":\0",0,2) != std::string::npos) return {};
    const auto path = fs::path(wide(relative)).lexically_normal();
    if (path.has_root_path() || folded(path.extension().native()) != L".CSS") return {};
    auto file = directory(folder);
    bool first = true;
    for (const auto& part : path) {
        if (first && part == L"..") {
            file = file.parent_path();
            if (file == file.root_path() || (!external && !inside_path(root_,file))) return {};
        } else {
            check_name(part.native());
            file /= part;
        }
        first = false;
        reject_link(file);
    }
    if (!fs::is_regular_file(file) || fs::file_size(file) > 2 * 1024 * 1024) return {};
    return TextFile::decode(read_file(file)).body;
}

fs::path Notebook::resolve_image(const std::string& relative) const {
    if (relative.find('\0') != std::string::npos) return {};
    auto path = absolute_path(root_ / wide(relative));
    auto valid = [&](const fs::path& file) -> fs::path {
        if (!inside_path(root_,file) || !image_file(file) || !fs::is_regular_file(file)) return {};
        for (auto part = file; !equal_path(root_,part); part = part.parent_path()) reject_link(part);
        return file;
    };
    auto file = valid(path);
    const auto directory = path.parent_path().filename();
    if (file.empty() && attachment_directory(directory.native()) && generated_image(path)) {
        file = valid(root_ / directory / path.filename());
        if (file.empty() && directory == legacy_attachment) {
            constexpr std::wstring_view old_prefix = L"图片-";
            const auto name = path.filename().native();
            if (name.starts_with(old_prefix))
                file = valid(root_ / attachment / (L"image-" + name.substr(old_prefix.size())));
        }
    }
    return file;
}

std::string Notebook::save_image(const std::string& bytes, const std::string& mime, const std::string& document) const {
    std::string extension;
    if (mime == "image/png" && bytes.starts_with("\x89PNG\r\n\x1a\n")) extension = ".png";
    if (mime == "image/jpeg" && bytes.starts_with("\xFF\xD8\xFF")) extension = ".jpg";
    if (extension.empty()) throw std::runtime_error("请选择 PNG 或 JPEG 图片。");
    Lock lock(mutex_);
    auto source = document.empty() ? fs::path() : note_path(document);
    auto parent = source.empty() ? root_ : source.parent_path();
    auto folder = parent / attachment;
    const bool created = fs::create_directory(folder);
    reject_link(folder);
    if (created) create_attachment_marker(folder);
    else if (std::ranges::any_of(old_attachment_markers,[&](auto name) {
        return GetFileAttributesW((folder / name).c_str()) != INVALID_FILE_ATTRIBUTES;
    })) migrate_attachment_markers(folder,entries(folder));
    auto path = folder / wide("image-" + unique_id() + extension);
    atomic_write(path,bytes,false);
    return document.empty() ? key_of(path) : url_path(utf8(path.lexically_relative(parent).generic_wstring()));
}

std::string Notebook::rebase_images(std::string_view body, const fs::path& from, const fs::path& to, const Json& links) const {
    if (!links.is_array() || links.empty() || equal_path(from,to)) return std::string(body);
    auto text = wide(body);
    std::vector<Json> positions(links.begin(),links.end());
    std::ranges::sort(positions, [](const Json& left,const Json& right) { return left.at("start") > right.at("start"); });
    size_t boundary = text.size();
    for (const auto& link : positions) {
        size_t start = link.at("start").get<size_t>(), end = link.at("end").get<size_t>();
        auto url = text_field(link,"url");
        if (start >= end || end > boundary || url.empty() || url.find(':') != std::string::npos) continue;
        auto suffix = url.find_first_of("?#");
        auto source = absolute_path(from / wide(percent_decode(url.substr(0,suffix))));
        auto file = resolve_image(utf8(source.native()));
        if (file.empty()) continue;
        auto relative = file.lexically_relative(to);
        std::string address;
        if (relative.empty()) {
            auto path = utf8(file.generic_wstring());
            address = path.starts_with("//") ? "file:" + url_path(path) :
                      "file:///" + path.substr(0,2) + url_path(path.substr(2));
        } else address = url_path(utf8(relative.generic_wstring()));
        if (suffix != std::string::npos) address += url.substr(suffix);
        text.replace(start,end-start,wide(address)); boundary = start;
    }
    return utf8(text);
}

Json Notebook::export_markdown(const Json& request, const fs::path& destination, bool replace, bool standalone) const {
    Lock lock(mutex_);
    auto key = text_field(request,"key");
    auto source = key.empty() ? fs::path() : note_path(key);
    bool same_file = !source.empty() && equal_path(source,destination);
    auto bytes = key.empty() || (standalone && !same_file && !fs::exists(source)) ?
        text_field(request,"text") : read_file(source);
    if (!key.empty() && (!standalone || same_file)) check_version(bytes,text_field(request,"version"));
    auto format = TextFile::decode(bytes);
    auto body = standalone ? normalize_text(text_field(request,"text")) : format.body;
    auto from = source.empty() ? directory(text_field(request,"folder")) : source.parent_path();
    auto exported = rebase_images(body,from,destination.parent_path(),request.value("images",Json()));
    bool changed = exported != format.body;
    if (changed) bytes = format.encode(exported);
    if (!same_file || changed) atomic_write(destination,bytes,replace);
    Json result = {{"format","md"},{"key",inside_path(root_,destination) ? Json(key_of(destination)) : Json()}};
    if (standalone && same_file) {
        result["version"] = fingerprint(bytes);
        result["encoding"] = format.encoding_name();
    }
    return result;
}
}
