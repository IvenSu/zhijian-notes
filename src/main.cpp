#include "window.hpp"
#include "mcp_server.hpp"
#include <objbase.h>
#include <shellapi.h>

int WINAPI wWinMain(HINSTANCE instance, HINSTANCE, PWSTR, int) {
    using namespace zb;
    int count = 0, result = 1;
    LPWSTR* args = CommandLineToArgvW(GetCommandLineW(), &count);
    bool mcp = args && count > 1 && std::wstring_view(args[1]) == L"--mcp";
    try {
        auto app = program_folder();
        if (mcp) {
            fs::path custom;
            if (count == 4 && std::wstring_view(args[2]) == L"--library" && *args[3]) {
                custom = fs::path(args[3]);
                if (!custom.is_absolute()) throw std::runtime_error("--library 需要绝对路径。");
            } else if (count != 2) throw std::runtime_error("用法：知简笔记.exe --mcp [--library 笔记库绝对路径]");
            result = run_mcp(app,custom);
        } else {
            HRESULT com = OleInitialize(nullptr);
            if (FAILED(com)) throw std::runtime_error("无法初始化 Windows 桌面组件。");
            struct OleGuard { ~OleGuard() { OleUninitialize(); } } guard;
            std::vector<fs::path> files;
            const bool background = count == 2 && std::wstring_view(args[1]) == L"--startup";
            if (!background) for (int i = 1; i < count; ++i) files.emplace_back(args[i]);
            result = run_window(instance,app,std::move(files),background);
        }
    } catch (const std::exception& error) {
        if (mcp) {
            auto log = GetStdHandle(STD_ERROR_HANDLE);
            if (log && log != INVALID_HANDLE_VALUE) {
                try { write_all(log,std::string(error.what()) + "\n"); } catch (...) {}
            }
        } else {
            std::wstring message;
            try { message = wide(error.what()); } catch (...) { message = L"知简笔记无法启动。"; }
            MessageBoxW(nullptr,message.c_str(),L"知简笔记",MB_OK | MB_ICONERROR);
        }
    }
    if (args) LocalFree(args);
    return result;
}
