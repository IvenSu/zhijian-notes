#include "mcp_server.hpp"
#include "app-version.hpp"
#include "notebook.hpp"
#include <algorithm>
#include <array>
#include <memory>

namespace zb {
namespace {
struct Argument { const char* name; const char* description; bool required = false; };

Json tool(const char* name, const char* description, std::initializer_list<Argument> args,
          bool read_only = false, bool destructive = false) {
    Json properties = Json::object(), required = Json::array();
    for (const auto& arg : args) {
        properties[arg.name] = {{"type","string"},{"description",arg.description}};
        if (arg.required) required.push_back(arg.name);
    }
    return {{"name",name},{"description",description},
            {"inputSchema",{{"type","object"},{"properties",properties},{"required",required},{"additionalProperties",false}}},
            {"annotations",{{"readOnlyHint",read_only},{"destructiveHint",destructive},{"openWorldHint",false}}}};
}

const Json& tools() {
    static const Json catalog = Json::array({
        tool("library_info","获取当前连接的知简笔记库路径。",{},true),
        tool("list_notes","按知简笔记目录顺序列出笔记和文件夹，可限定文件夹或按标题搜索。",{
            {"folder","库内文件夹路径，省略时列出全库。"},
            {"query","可选标题关键词，匹配忽略大小写。"}
        },true),
        tool("search_notes","搜索知简笔记的标题与 Markdown 正文，返回匹配的笔记清单。",{
            {"query","关键词，匹配忽略大小写。",true},{"folder","可选库内文件夹，包含其下级。"}
        },true),
        tool("read_note","读取笔记 Markdown 正文、编码和当前版本。",{{"key","来自笔记清单的库内路径。",true}},true),
        tool("create_note","创建 Markdown 笔记。名称冲突时使用可用的文件名。",{
            {"title","笔记名称。省略时尝试从正文首行提取英文名称，否则使用 Untitled。"},{"text","Markdown 正文。",true},{"folder","上级路径，空值表示笔记库根目录。"}
        }),
        tool("update_note","根据已读取版本更新正文或名称，返回最新笔记。",{
            {"key","来自清单的笔记路径。",true},{"version","read_note 返回的版本。",true},
            {"text","新的完整 Markdown 正文，省略表示保留正文。"},{"title","新名称，省略表示保留名称。"}
        },false,true),
        tool("move_note","移动笔记或调整同级顺序，可指定另一项作为排序基准。",{
            {"key","笔记路径。",true},{"version","read_note 返回的版本。",true},{"folder","目标文件夹，空字符串表示笔记库根目录。",true},
            {"position","可选：before、after、first 或 last。"},{"anchor","before 或 after 对应的同级项目路径。"}
        }),
        tool("delete_note","将指定版本的笔记移出笔记库，返回可恢复副本的路径。",{
            {"key","笔记路径。",true},{"version","read_note 返回的版本。",true}
        },false,true),
        tool("create_folder","在知简笔记库中新建文件夹。",{
            {"title","文件夹名称。",true},{"folder","上级路径，空值表示笔记库根目录。"}
        }),
        tool("move_folder","移动、重命名文件夹或调整同级顺序。",{
            {"key","文件夹路径。",true},{"folder","目标上级路径，空字符串表示笔记库根目录。",true},
            {"title","可选新名称。"},{"position","可选：before、after、first 或 last。"},{"anchor","before 或 after 对应的同级项目路径。"}
        }),
        tool("remove_empty_folder","删除指定的空文件夹。",{{"key","文件夹路径。",true}},false,true)
    });
    return catalog;
}

void validate(const Json& schema, const Json& fields) {
    if (!fields.is_object()) throw std::runtime_error("工具参数必须是对象。");
    for (const auto& arg : schema.at("required")) {
        auto name = arg.get<std::string>();
        if (!fields.contains(name)) throw std::runtime_error("缺少参数：" + name);
    }
    for (const auto& [key, val] : fields.items()) {
        if (!schema.at("properties").contains(key) || !val.is_string())
            throw std::runtime_error("参数无效：" + key);
    }
}

Json list_notes(const Notebook& book, const Json& fields, bool search_body) {
    auto catalog = book.index();
    auto parent = text_field(fields,"folder");
    auto query = folded(wide(text_field(fields,"query")));
    if (search_body && query.empty()) throw std::runtime_error("请输入搜索关键词。");
    if (parent.empty() && query.empty()) {
        catalog["count"] = catalog.at("notes").size();
        catalog.erase("sorts");
        return catalog;
    }
    Json matched = Json::array(), folders = Json::array(), unreadable = Json::array(), children = Json::object();
    for (auto& note : catalog.at("notes")) {
        auto key = text_field(note,"key");
        if (!key_within(parent,key)) continue;
        bool match = query.empty() || folded(wide(text_field(note,"title"))).find(query) != std::wstring::npos;
        if (!match && search_body) {
            try { match = folded(wide(book.read_text(key))).find(query) != std::wstring::npos; }
            catch (const std::exception&) { unreadable.push_back(key); }
        }
        if (match) matched.push_back(std::move(note));
    }
    Json result;
    result["count"] = matched.size();
    result["notes"] = std::move(matched);
    if (query.empty()) {
        for (auto& folder : catalog.at("folders"))
            if (key_within(parent,folder.get<std::string>())) folders.push_back(std::move(folder));
        for (auto& [key, siblings] : catalog.at("children").items())
            if (key_within(parent,key)) children[key] = std::move(siblings);
        result["folders"] = std::move(folders);
        result["children"] = std::move(children);
    }
    if (!unreadable.empty()) result["unreadable"] = std::move(unreadable);
    return result;
}

Json invoke(const Notebook& book, const std::string& name, Json fields) {
    const auto& catalog = tools();
    auto tool_schema = std::ranges::find_if(catalog, [&](const Json& entry) { return text_field(entry,"name") == name; });
    if (tool_schema == catalog.end()) throw std::runtime_error("未知工具：" + name);
    validate(tool_schema->at("inputSchema"),fields);
    auto key = text_field(fields,"key"), version = text_field(fields,"version");
    if (name == "library_info") return {{"path",utf8(book.folder().native())}};
    if (name == "list_notes" || name == "search_notes") return list_notes(book,fields,name == "search_notes");
    if (name == "read_note") return book.open(key);
    if (name == "create_note") {
        auto created = book.save(fields,false);
        return book.open(text_field(created.at("info"),"key"));
    }
    if (name == "update_note") {
        if (version.empty()) throw std::runtime_error("请先读取笔记版本。");
        if (!fields.contains("text") && !fields.contains("title")) throw std::runtime_error("请指定正文或标题。");
        auto note = book.open(key);
        if (!fields.contains("text")) fields["text"] = note.at("text");
        if (!fields.contains("title")) fields["title"] = note.at("info").at("title");
        auto saved = book.save(fields,false);
        auto result = book.open(text_field(saved.at("info"),"key"));
        result["notice"] = saved.at("notice");
        return result;
    }
    if (name == "move_note" || name == "move_folder") {
        if (name == "move_note" && version.empty()) throw std::runtime_error("请先读取笔记版本。");
        fields["kind"] = name == "move_note" ? "note" : "folder";
        return book.move(fields);
    }
    if (name == "delete_note") return book.delete_note(key,version);
    if (name == "create_folder") return {{"key",book.create_folder(text_field(fields,"folder"),text_field(fields,"title"))}};
    if (name == "remove_empty_folder") { book.remove_folder(key); return {{"key",key}}; }
    throw std::runtime_error("未知工具。");
}

struct RpcError { int code; std::string message; };

class StdioServer {
public:
    StdioServer(fs::path app, fs::path custom) : app_(std::move(app)), custom_(std::move(custom)) {}
    Json dispatch(const Json& request) {
        if (!request.is_object() || request.value("jsonrpc","") != "2.0" || !request.contains("method") ||
            !request["method"].is_string()) throw RpcError{-32600,"Invalid Request"};
        auto method = text_field(request,"method");
        if (!request.contains("id")) return nullptr;
        const auto& id = request.at("id");
        if (!id.is_string() && !id.is_number_integer()) throw RpcError{-32600,"Invalid request ID"};
        auto fields = request.value("params",Json::object());
        if (!fields.is_object()) throw RpcError{-32602,"Invalid params"};
        if (method == "initialize") {
            auto version = text_field(fields,"protocolVersion");
            if (version.empty()) throw RpcError{-32602,"protocolVersion is required"};
            if (version != "2025-06-18" && version != "2025-03-26" && version != "2024-11-05") version = "2025-11-25";
            structured_ = version == "2025-11-25" || version == "2025-06-18";
            initialized_ = true;
            return {{"protocolVersion",version},{"capabilities",{{"tools",Json::object()}}},
                    {"serverInfo",{{"name","zhijian-notes"},{"title","知简笔记"},{"version",app_version}}},
                    {"instructions","先获取笔记库和清单。更新、移动或删除笔记时使用最新的 key 和 version。"}};
        }
        if (method == "ping") return Json::object();
        if (!initialized_) throw RpcError{-32002,"Server not initialized"};
        if (method == "tools/list") return {{"tools",tools()}};
        if (method == "tools/call") {
            Json result;
            bool error = false;
            try {
                if (!book_) {
                    auto directory = custom_.empty() ? preferred_library(app_) : custom_;
                    book_ = std::make_unique<Notebook>(app_,directory,custom_.empty() && equal_path(directory,default_library(app_)));
                }
                auto arguments = fields.value("arguments",Json::object());
                result = invoke(*book_,text_field(fields,"name"),arguments);
            } catch (const std::exception& e) { result = {{"error",e.what()}}; error = true; }
            Json response = {{"content", Json::array({{{"type","text"},{"text",result.dump(-1,' ',false,Json::error_handler_t::replace)}}})},
                             {"isError",error}};
            if (structured_ && !error) response["structuredContent"] = std::move(result);
            return response;
        }
        throw RpcError{-32601,"Method not found"};
    }
private:
    fs::path app_, custom_;
    std::unique_ptr<Notebook> book_;
    bool initialized_ = false, structured_ = false;
};

Json rpc_error(Json id, int code, const std::string& error) {
    return {{"jsonrpc","2.0"},{"id",id},{"error",{{"code",code},{"message",error}}}};
}

Json process(StdioServer& server, const std::string& line) {
    auto request = Json::parse(line,nullptr,false);
    if (request.is_discarded()) return rpc_error(nullptr,-32700,"Parse error");
    Json id;
    if (request.is_object() && request.contains("id") && (request["id"].is_string() || request["id"].is_number_integer()))
        id = request["id"];
    try {
        auto result = server.dispatch(request);
        if (!request.contains("id")) return nullptr;
        return {{"jsonrpc","2.0"},{"id",id},{"result",result}};
    } catch (const RpcError& error) { return rpc_error(id,error.code,error.message); }
    catch (const std::exception& error) { return rpc_error(id,-32602,error.what()); }
}
}

int run_mcp(const fs::path& app, const fs::path& override_library) {
    HANDLE input = GetStdHandle(STD_INPUT_HANDLE), output = GetStdHandle(STD_OUTPUT_HANDLE);
    if (!input || input == INVALID_HANDLE_VALUE || !output || output == INVALID_HANDLE_VALUE) return 2;
    StdioServer server(app,override_library);
    std::string line;
    std::array<char,16384> buffer;
    bool overflow = false;
    try {
        DWORD length;
        while (ReadFile(input,buffer.data(),static_cast<DWORD>(buffer.size()),&length,nullptr) && length) {
            for (DWORD i = 0; i < length; ++i) {
                char byte = buffer[i];
                if (byte != '\n') {
                    if (line.size() < 128 * 1024 * 1024) line += byte;
                    else overflow = true;
                    continue;
                }
                if (!line.empty() && line.back() == '\r') line.pop_back();
                auto response = overflow ? rpc_error(nullptr,-32600,"Message too large") : process(server,line);
                if (!response.is_null()) write_all(output,response.dump(-1,' ',false,Json::error_handler_t::replace) + "\n");
                line.clear(); overflow = false;
            }
        }
    } catch (const std::exception&) { return 2; }
    return 0;
}
}
