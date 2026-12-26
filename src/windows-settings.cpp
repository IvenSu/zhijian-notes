#include "windows-settings.hpp"
#include <array>
#include <shellapi.h>
#include <shlobj.h>
#include <shlwapi.h>

namespace zb {
namespace {
constexpr wchar_t app_name[] = L"知简笔记";
constexpr wchar_t run_key[] = L"Software\\Microsoft\\Windows\\CurrentVersion\\Run";
constexpr wchar_t startup_name[] = L"ZhijianNotes";
constexpr wchar_t capabilities[] = L"Software\\ZhijianNotes\\Capabilities";
constexpr wchar_t markdown_progid[] = L"ZhijianNotes.Markdown";

std::wstring quoted_program() { return L"\"" + program_path().native() + L"\""; }
std::wstring startup_command() { return quoted_program() + L" --startup"; }

void write_setting(const std::wstring& path, const wchar_t* name, const std::wstring& value,
                   std::string_view operation) {
    const auto status = RegSetKeyValueW(HKEY_CURRENT_USER,path.c_str(),name,REG_SZ,value.c_str(),
                                        static_cast<DWORD>((value.size()+1)*sizeof(wchar_t)));
    if (status != ERROR_SUCCESS) fail_win(operation,status);
}

void register_markdown() {
    constexpr std::string_view operation = "注册 Markdown 默认应用";
    const auto command = quoted_program();
    const auto progid = std::wstring(L"Software\\Classes\\") + markdown_progid;
    write_setting(progid,nullptr,L"Markdown 文档",operation);
    write_setting(progid+L"\\DefaultIcon",nullptr,command+L",0",operation);
    write_setting(progid+L"\\shell\\open\\command",nullptr,command+L" \"%1\"",operation);
    write_setting(capabilities,L"ApplicationName",app_name,operation);
    write_setting(capabilities,L"ApplicationDescription",L"打开和编辑 Markdown 文档。",operation);
    for (const auto* extension : {L".md",L".markdown"}) {
        write_setting(std::wstring(capabilities)+L"\\FileAssociations",extension,markdown_progid,operation);
        auto open_with = std::wstring(L"Software\\Classes\\")+extension+L"\\OpenWithProgids";
        const auto status = RegSetKeyValueW(HKEY_CURRENT_USER,open_with.c_str(),markdown_progid,REG_NONE,nullptr,0);
        if (status != ERROR_SUCCESS) fail_win(operation,status);
    }
    write_setting(L"Software\\RegisteredApplications",app_name,capabilities,operation);
}
}

bool starts_at_sign_in() {
    std::array<wchar_t, MAX_PATH+1> command{};
    DWORD bytes = sizeof(command);
    const auto status = RegGetValueW(HKEY_CURRENT_USER,run_key,startup_name,RRF_RT_REG_SZ,nullptr,command.data(),&bytes);
    if (status == ERROR_FILE_NOT_FOUND || status == ERROR_PATH_NOT_FOUND || status == ERROR_MORE_DATA) return false;
    if (status != ERROR_SUCCESS) fail_win("读取开机自启设置",status);
    return command.data() == startup_command();
}

void set_start_at_sign_in(bool enabled) {
    if (enabled) {
        const auto command = startup_command();
        if (command.size() > MAX_PATH) throw std::runtime_error("程序路径过长，无法登记开机自启。");
        write_setting(run_key,startup_name,command,"开启开机自启");
    } else {
        const auto status = RegDeleteKeyValueW(HKEY_CURRENT_USER,run_key,startup_name);
        if (status != ERROR_SUCCESS && status != ERROR_FILE_NOT_FOUND && status != ERROR_PATH_NOT_FOUND)
            fail_win("关闭开机自启",status);
    }
}

bool is_markdown_default() {
    DWORD length = 0;
    AssocQueryStringW(ASSOCF_NONE,ASSOCSTR_EXECUTABLE,L".md",L"open",nullptr,&length);
    if (!length) return false;
    std::wstring executable(length,L'\0');
    if (AssocQueryStringW(ASSOCF_NONE,ASSOCSTR_EXECUTABLE,L".md",L"open",executable.data(),&length) != S_OK) return false;
    return equal_path(executable.c_str(),program_path());
}

void open_markdown_defaults(HWND owner) {
    register_markdown();
    SHChangeNotify(SHCNE_ASSOCCHANGED,SHCNF_IDLIST,nullptr,nullptr);
    const auto target = L"ms-settings:defaultapps?registeredAppUser=" + wide(url_path(utf8(app_name)));
    if (reinterpret_cast<INT_PTR>(ShellExecuteW(owner,L"open",target.c_str(),nullptr,nullptr,SW_SHOWNORMAL)) > 32) return;
    if (reinterpret_cast<INT_PTR>(ShellExecuteW(owner,L"open",L"ms-settings:defaultapps",nullptr,nullptr,SW_SHOWNORMAL)) <= 32)
        throw std::runtime_error("无法打开 Windows 默认应用设置。");
}
}
