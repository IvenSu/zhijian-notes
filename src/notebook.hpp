#pragma once
#include "platform.hpp"

namespace zb {
class Notebook {
public:
    Notebook(const fs::path& app, const fs::path& directory, bool create = false);
    const fs::path& folder() const { return root_; }
    const fs::path& order_file() const { return order_; }
    Json index() const;
    void sort_folder(const std::string& folder, const std::string& by) const;
    Json open(const std::string& key, const FilePrefix& preview = {}) const;
    std::string read_text(const std::string& key) const;
    Json clone_note(const std::string& key) const;
    Json save(const Json& fields, bool recover = true) const;
    Json move(const Json& fields) const;
    std::string create_folder(const std::string& parent, const std::string& name) const;
    void remove_folder(const std::string& key) const;
    Json delete_note(const std::string& key, const std::string& version) const;
    Json list_trash() const;
    std::string read_trash(const std::string& id) const;
    Json change_trash(const Json& ids, bool restore) const;
    Json import_file(const fs::path& source, const std::string& folder = {}) const;
    Json import_folder(const fs::path& source, const std::string& folder) const;
    Json export_markdown(const Json& request, const fs::path& destination, bool replace, bool standalone = false) const;
    std::string save_image(const std::string& bytes, const std::string& mime, const std::string& document = {}) const;
    std::string preview_style(const std::string& folder, const std::string& relative, bool external) const;
    fs::path resolve_image(const std::string& relative) const;
    std::string key_of(const fs::path& path) const;

    static std::wstring safe_title(const std::string& title, const std::string& body = {});
    static bool supports(const fs::path& path);
private:
    fs::path app_, root_, order_;
    Handle mutex_;
    fs::path directory(const std::string& key) const;
    fs::path note_path(const std::string& key) const;
    Json describe(const fs::path& file, std::string_view bytes, TextFile&& text, bool with_text) const;
    Json read_order() const;
    void write_order(const Json& order) const;
    std::string rebase_images(std::string_view body, const fs::path& from, const fs::path& to, const Json& links) const;
};

fs::path data_folder(const fs::path& app);
fs::path default_library(const fs::path& app);
fs::path library_preference(const fs::path& app);
fs::path preferred_library(const fs::path& app);
void remember_library(const fs::path& app, const Notebook& book);
}
