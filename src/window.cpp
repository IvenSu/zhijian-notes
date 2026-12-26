#include "window.hpp"
#include "notebook.hpp"
#include "windows-settings.hpp"
#include "WebView2Guids.hpp"
#include <wrl/client.h>
#include <shellapi.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <urlmon.h>
#include <wincrypt.h>
#include <miniz.h>
#include <algorithm>
#include <array>
#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <thread>

namespace zb {
namespace {
using Microsoft::WRL::ComPtr;
// The original origin and mutex let upgrades reuse preferences and coordinate with an open older instance.
constexpr wchar_t origin[] = L"https://jianjian.invalid";
constexpr wchar_t preview_frame[] = L"https://preview.invalid/frame.html";
constexpr wchar_t window_class[] = L"Zhijian.Notes.Native";
constexpr wchar_t old_window_class[] = L"Zhibai.Notes.Native";
constexpr wchar_t desktop_mutex[] = L"Local\\Zhibai.Notes.Desktop";
constexpr UINT notify_tray = WM_APP + 1, notify_work = WM_APP + 2, quit_window = WM_APP + 3, show_window = WM_APP + 4;
constexpr UINT tray_open = 200, tray_quit = 201;
constexpr UINT watch_timer = 1;
constexpr ULONG_PTR open_file_message = 0x5A424D44;

void checked(HRESULT hr, std::string_view message) {
    if (FAILED(hr)) throw std::runtime_error(std::string(message) + "（" + std::to_string(static_cast<uint32_t>(hr)) + "）");
}

template <class Object, class Getter>
std::wstring com_string(Object* object, Getter get) {
    LPWSTR value = nullptr;
    auto result = (object->*get)(&value);
    std::unique_ptr<wchar_t,decltype(&CoTaskMemFree)> owner(value, CoTaskMemFree);
    if (FAILED(result) || !value) return {};
    return std::wstring(value);
}

template <class Interface, class Handler = decltype(&Interface::Invoke)> class Callback;
template <class Interface, class... Args>
class Callback<Interface,HRESULT (STDMETHODCALLTYPE Interface::*)(Args...)> final : public Interface {
public:
    explicit Callback(std::function<HRESULT(Args...)> run) : handler_(std::move(run)) {}
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (!IsEqualIID(id,__uuidof(IUnknown)) && !IsEqualIID(id,__uuidof(Interface))) return E_NOINTERFACE;
        *out = static_cast<Interface*>(this);
        AddRef();
        return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return ++refs_; }
    ULONG STDMETHODCALLTYPE Release() override {
        auto remaining = --refs_;
        if (!remaining) delete this;
        return remaining;
    }
    HRESULT STDMETHODCALLTYPE Invoke(Args... args) override {
        try { return handler_(args...); }
        catch (...) { return E_FAIL; }
    }
private:
    std::atomic<ULONG> refs_{1};
    std::function<HRESULT(Args...)> handler_;
};

template <class Interface, class Fn> ComPtr<Interface> callback(Fn function) {
    ComPtr<Interface> result;
    result.Attach(new Callback<Interface>(std::move(function)));
    return result;
}

class BrowserOptions final : public ICoreWebView2EnvironmentOptions {
public:
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID id, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (!IsEqualIID(id,__uuidof(IUnknown)) && !IsEqualIID(id,__uuidof(ICoreWebView2EnvironmentOptions))) return E_NOINTERFACE;
        *out = static_cast<ICoreWebView2EnvironmentOptions*>(this);
        AddRef();
        return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return ++refs_; }
    ULONG STDMETHODCALLTYPE Release() override {
        auto remaining = --refs_;
        if (!remaining) delete this;
        return remaining;
    }
    HRESULT STDMETHODCALLTYPE get_AdditionalBrowserArguments(LPWSTR* value) override { return copy(arguments_,value); }
    HRESULT STDMETHODCALLTYPE put_AdditionalBrowserArguments(LPCWSTR value) override { arguments_ = value ? value : L""; return S_OK; }
    HRESULT STDMETHODCALLTYPE get_Language(LPWSTR* value) override { return copy(language_,value); }
    HRESULT STDMETHODCALLTYPE put_Language(LPCWSTR value) override { language_ = value ? value : L""; return S_OK; }
    HRESULT STDMETHODCALLTYPE get_TargetCompatibleBrowserVersion(LPWSTR* value) override { return copy(version_,value); }
    HRESULT STDMETHODCALLTYPE put_TargetCompatibleBrowserVersion(LPCWSTR value) override { version_ = value ? value : L""; return S_OK; }
    HRESULT STDMETHODCALLTYPE get_AllowSingleSignOnUsingOSPrimaryAccount(BOOL* value) override {
        if (!value) return E_POINTER;
        *value = allow_;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE put_AllowSingleSignOnUsingOSPrimaryAccount(BOOL value) override { allow_ = value; return S_OK; }
private:
    static HRESULT copy(const std::wstring& value, LPWSTR* result) {
        if (!result) return E_POINTER;
        auto bytes = (value.size() + 1) * sizeof(wchar_t);
        *result = static_cast<LPWSTR>(CoTaskMemAlloc(bytes));
        if (!*result) return E_OUTOFMEMORY;
        memcpy(*result,value.c_str(),bytes);
        return S_OK;
    }
    std::atomic<ULONG> refs_{1};
    std::wstring arguments_ = L"--disable-background-networking --disable-component-update";
    std::wstring language_, version_ = L"131.0.2903.40";
    BOOL allow_ = FALSE;
};

class Resources {
public:
    explicit Resources(HINSTANCE instance) {
        auto res = FindResourceW(instance, MAKEINTRESOURCEW(102), RT_RCDATA);
        auto memory = res ? LockResource(LoadResource(instance,res)) : nullptr;
        if (!memory || !mz_zip_reader_init_mem(&zip_,memory,SizeofResource(instance,res),0))
            throw std::runtime_error("知简笔记离线资源无法读取。");
    }
    ~Resources() { mz_zip_reader_end(&zip_); }
    // All resource callbacks run on the same STA. Keep only the bundled
    // Markdown engine warm, never user files or optional diagram libraries.
    std::shared_ptr<const std::string> get(const std::string& key) {
        const bool engine = key == "vditor/dist/js/lute/lute.min.js";
        if (engine && lute_) return lute_;
        auto at = mz_zip_reader_locate_file(&zip_,key.c_str(),nullptr,MZ_ZIP_FLAG_CASE_SENSITIVE);
        if (at < 0) return {};
        mz_zip_archive_file_stat entry{};
        if (!mz_zip_reader_file_stat(&zip_,at,&entry) || entry.m_uncomp_size > UINT_MAX) return {};
        auto result = std::make_shared<std::string>(static_cast<size_t>(entry.m_uncomp_size),'\0');
        if (!mz_zip_reader_extract_to_mem(&zip_,at,result->data(),result->size(),0)) return {};
        if (engine) lute_ = result;
        return result;
    }
private:
    std::shared_ptr<const std::string> lute_;
    mz_zip_archive zip_{};
};

const wchar_t* mime_type(std::string_view path) {
    auto extension = path.substr(path.rfind('.') == std::string_view::npos ? path.size() : path.rfind('.'));
    std::string ext(extension);
    for (auto& ch : ext) if (ch >= 'A' && ch <= 'Z') ch += 'a' - 'A';
    if (ext == ".html") return L"text/html; charset=utf-8";
    if (ext == ".css") return L"text/css; charset=utf-8";
    if (ext == ".js") return L"text/javascript; charset=utf-8";
    if (ext == ".svg") return L"image/svg+xml";
    if (ext == ".png") return L"image/png";
    if (ext == ".jpg" || ext == ".jpeg") return L"image/jpeg";
    if (ext == ".gif") return L"image/gif";
    if (ext == ".webp") return L"image/webp";
    if (ext == ".bmp") return L"image/bmp";
    if (ext == ".woff2") return L"font/woff2";
    if (ext == ".woff") return L"font/woff";
    if (ext == ".ttf") return L"font/ttf";
    if (ext == ".ico") return L"image/x-icon";
    return L"application/octet-stream";
}

std::string clipboard_image(const std::string& base64) {
    if (base64.size() > MAXDWORD) throw std::runtime_error("图片过大。");
    DWORD count = 0, length = static_cast<DWORD>(base64.size());
    if (!CryptStringToBinaryA(base64.c_str(),length,CRYPT_STRING_BASE64,nullptr,&count,nullptr,nullptr))
        throw std::runtime_error("图片数据无效。");
    std::string bytes(count,'\0');
    if (!CryptStringToBinaryA(base64.c_str(),length,CRYPT_STRING_BASE64,reinterpret_cast<BYTE*>(bytes.data()),&count,nullptr,nullptr))
        throw std::runtime_error("无法读取图片。");
    bytes.resize(count);
    return bytes;
}

void copy_text(HWND owner, const std::string& text) {
    if (text.empty()) return;
    auto content = wide(text);
    BOOL opened = FALSE;
    for (int attempt = 0; attempt < 4 && !opened; ++attempt) {
        opened = OpenClipboard(owner);
        if (!opened) Sleep(25);
    }
    if (!opened) fail_win("打开剪贴板");
    struct ClipboardGuard { ~ClipboardGuard() { CloseClipboard(); } } guard;
    const auto bytes = (content.size() + 1) * sizeof(wchar_t);
    auto memory = GlobalAlloc(GMEM_MOVEABLE,bytes);
    if (!memory) fail_win("复制正文");
    auto data = GlobalLock(memory);
    if (!data) { GlobalFree(memory); fail_win("复制正文"); }
    memcpy(data,content.c_str(),bytes);
    GlobalUnlock(memory);
    if (!EmptyClipboard() || !SetClipboardData(CF_UNICODETEXT,memory)) {
        GlobalFree(memory); fail_win("写入剪贴板");
    }
}

void open_link(HWND hwnd, const std::string& url) {
    ComPtr<IUri> uri;
    DWORD scheme = 0;
    auto address = wide(url);
    if (FAILED(CreateUri(address.c_str(),Uri_CREATE_NO_IE_SETTINGS,0,&uri)) ||
        FAILED(uri->GetScheme(&scheme)) || (scheme != URL_SCHEME_HTTP && scheme != URL_SCHEME_HTTPS))
        throw std::runtime_error("请选择 HTTP 或 HTTPS 网页链接。");
    BSTR host = nullptr;
    uri->GetHost(&host);
    bool valid = host && SysStringLen(host);
    SysFreeString(host);
    if (!valid || reinterpret_cast<INT_PTR>(ShellExecuteW(hwnd,L"open",address.c_str(),nullptr,nullptr,SW_SHOWNORMAL)) <= 32)
        throw std::runtime_error("无法打开网页链接。");
}

struct Picked { fs::path path; UINT filter = 1; std::vector<fs::path> files; };

fs::path shell_path(IShellItem* item) {
    PWSTR value = nullptr;
    checked(item->GetDisplayName(SIGDN_FILESYSPATH,&value),"无法读取文件路径");
    std::unique_ptr<wchar_t,decltype(&CoTaskMemFree)> owned(value,CoTaskMemFree);
    return absolute_path(value);
}

Picked choose(HWND owner, const fs::path& initial, const wchar_t* title, bool save, bool folder,
              const std::wstring& name = {}, bool multiple = false) {
    ComPtr<IFileDialog> dialog;
    checked(CoCreateInstance(save ? CLSID_FileSaveDialog : CLSID_FileOpenDialog,
        nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&dialog)), "无法打开 Windows 文件选择窗口");
    DWORD options = 0;
    dialog->GetOptions(&options);
    options |= FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST;
    if (folder) options |= FOS_PICKFOLDERS;
    else options |= save ? FOS_OVERWRITEPROMPT : FOS_FILEMUSTEXIST;
    if (multiple) options |= FOS_ALLOWMULTISELECT;
    dialog->SetOptions(options);
    dialog->SetTitle(title);
    if (!folder) {
        const COMDLG_FILTERSPEC export_types[] = {{L"Markdown 文档 (*.md)",L"*.md"},{L"PDF 文档 (*.pdf)",L"*.pdf"}};
        const COMDLG_FILTERSPEC import_types[] = {{L"Markdown 文件 (*.md;*.markdown)",L"*.md;*.markdown"}};
        dialog->SetFileTypes(save ? 2 : 1, save ? export_types : import_types);
        if (save) dialog->SetFileName(name.c_str());
    }
    ComPtr<IShellItem> location;
    if (SUCCEEDED(SHCreateItemFromParsingName(initial.c_str(),nullptr,IID_PPV_ARGS(&location)))) dialog->SetFolder(location.Get());
    HRESULT status = dialog->Show(owner);
    if (status == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return {};
    checked(status,"无法选择文件");
    Picked result;
    if (multiple) {
        ComPtr<IFileOpenDialog> open_dialog;
        checked(dialog.As(&open_dialog),"无法获取所选文件");
        ComPtr<IShellItemArray> items;
        checked(open_dialog->GetResults(&items),"无法获取所选文件");
        DWORD count = 0;
        checked(items->GetCount(&count),"无法读取文件数量");
        for (DWORD i = 0; i < count; ++i) {
            ComPtr<IShellItem> item;
            checked(items->GetItemAt(i,&item),"无法读取所选文件");
            result.files.push_back(shell_path(item.Get()));
        }
        return result;
    }
    ComPtr<IShellItem> item;
    checked(dialog->GetResult(&item),"无法获取文件");
    result.path = shell_path(item.Get());
    dialog->GetFileTypeIndex(&result.filter);
    return result;
}

std::wstring web_message(const Json& message) {
    return wide(message.dump(-1,' ',false,Json::error_handler_t::replace));
}

class Worker {
public:
    using Action = std::function<Json()>;
    void start(HWND window) {
        window_ = window;
        thread_ = std::thread([this] { run(); });
    }
    ~Worker() {
        {
            std::lock_guard lock(mutex_);
            stop_ = true;
        }
        wake_.notify_one();
        if (thread_.joinable()) thread_.join();
    }
    void submit(Json id, Action action) {
        {
            std::lock_guard lock(mutex_);
            queue_.emplace_back(std::move(id),std::move(action));
        }
        wake_.notify_one();
    }
    void publish(std::wstring response) {
        {
            std::lock_guard lock(mutex_);
            results_.push_back(std::move(response));
        }
        PostMessageW(window_,notify_work,0,0);
    }
    std::deque<std::wstring> take() {
        std::lock_guard lock(mutex_);
        return std::exchange(results_,{});
    }
private:
    void run() {
        while (true) {
            std::unique_lock lock(mutex_);
            wake_.wait(lock,[this] { return stop_ || !queue_.empty(); });
            if (stop_) return;
            auto [id,action] = std::move(queue_.front());
            queue_.pop_front(); lock.unlock();
            std::wstring response;
            try {
                Json result = {{"id",id},{"ok",true}};
                result["data"] = action();
                response = web_message(result);
            } catch (const std::exception& e) {
                response = web_message({{"id",id},{"ok",false},{"error",e.what()}});
            }
            publish(std::move(response));
        }
    }
    HWND window_ = nullptr;
    std::mutex mutex_;
    std::condition_variable wake_;
    std::thread thread_;
    std::deque<std::pair<Json,Action>> queue_;
    std::deque<std::wstring> results_;
    bool stop_ = false;
};

Json library_state(const fs::path& app, const Notebook& book) {
    auto index = book.index();
    index["path"] = utf8(book.folder().native());
    index["isDefault"] = equal_path(book.folder(),default_library(app));
    return index;
}

struct OpenFile {
    fs::path path;
    std::shared_ptr<Notebook> storage;
    std::string token, key;

    std::string prefix() const { return "external/" + token + "/"; }
    Json fields(Json request) const {
        request["key"] = key;
        request["title"] = utf8(path.stem().native());
        return request;
    }
};

// All top-level windows share the STA and the instance mutex. An empty path opens the library.
std::deque<fs::path> launches;
void launch(fs::path path = {}) {
    launches.push_back(std::move(path));
    PostThreadMessageW(GetCurrentThreadId(),WM_NULL,0,0);
}

// Only accessed by the window's serial I/O worker.
struct DocumentStream {
    std::string body;
    size_t offset = 0;
    void take(Json& result, size_t limit) {
        size_t end = std::min(offset + limit,body.size());
        while (end < body.size() && (body[end] & 0xc0) == 0x80) --end;
        result["text"] = body.substr(offset,end-offset);
        result["more"] = end < body.size();
        offset = end;
        if (end == body.size()) { std::string{}.swap(body); offset = 0; }
    }
};

class Window : public std::enable_shared_from_this<Window> {
public:
    Window(HINSTANCE instance, fs::path app, fs::path path, Resources& resources)
        : instance_(instance), app_(std::move(app)), path_(std::move(path)), resources_(resources) {
        if (viewer()) return;
        try {
            auto preferred = preferred_library(app_);
            book_ = std::make_shared<Notebook>(app_,preferred,equal_path(preferred,default_library(app_)));
        } catch (const std::exception& e) {
            warning_ = "上次选择的笔记库暂时无法打开，已载入默认笔记库。" + std::string(e.what());
            book_ = std::make_shared<Notebook>(app_,default_library(app_),true);
        }
    }
    ~Window() {
        close_watch();
        if (controller_) controller_->Close();
    }
    void open(bool background, size_t index, ICoreWebView2Environment* environment);
    ICoreWebView2Environment* environment() const { return environment_.Get(); }
    bool alive() const { return hwnd_ != nullptr; }
    bool viewer() const { return !path_.empty(); }
    bool matches(const fs::path& path) const {
        return alive() && (path.empty() ? !viewer() : viewer() && equal_path(path_,path));
    }
    void restore_window();
private:
    HINSTANCE instance_;
    fs::path app_, path_;
    Resources& resources_;
    std::shared_ptr<Notebook> book_;
    std::shared_ptr<OpenFile> file_;
    DocumentStream stream_;
    HWND hwnd_ = nullptr;
    UINT taskbar_created_ = 0;
    bool tray_ = false, ready_ = false, quitting_ = false, print_pending_ = false;
    int browser_visible_ = -1;
    HANDLE watch_ = INVALID_HANDLE_VALUE;
    fs::file_time_type order_time_{};
    std::string warning_;
    fs::path pdf_path_;
    std::string pdf_token_;
    bool pdf_replace_ = false;
    ComPtr<ICoreWebView2Environment> environment_;
    ComPtr<ICoreWebView2Controller> controller_;
    ComPtr<ICoreWebView2> core_;
    Worker worker_;
    static LRESULT CALLBACK route(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam);
    LRESULT window_proc(UINT message, WPARAM wparam, LPARAM lparam);
    void start_browser();
    void create_controller(ICoreWebView2Environment* environment);
    void attach_browser(ICoreWebView2Controller* controller);
    void startup_error(std::string_view reason);
    void resize();
    void set_browser_visible(bool visible);
    bool add_tray();
    void remove_tray();
    void tray_menu();
    void exit_window();
    void close_watch();
    void start_watch();
    void poll_changes();
    void post(const Json& message);
    void answer(const Json& id, Json data);
    void error(const Json& id, const std::string& message);
    void receive(ICoreWebView2WebMessageReceivedEventArgs* args);
    void dispatch(const Json& id, Json fields);
    bool enqueue_file(const COPYDATASTRUCT* transfer);
    // WebView2 may deliver callbacks after this particular window has closed.
    template<class Interface, class Fn> ComPtr<Interface> listen(Fn fn) {
        return callback<Interface>([weak=weak_from_this(),fn=std::move(fn)](auto... args) -> HRESULT {
            auto self = weak.lock();
            return self && self->alive() ? fn(args...) : S_OK;
        });
    }
    std::shared_ptr<OpenFile> mounted_file(std::string_view path) const;
    std::shared_ptr<OpenFile> file_for(const Json& req) const;
    void resource(ICoreWebView2WebResourceRequestedEventArgs* args);
    void save_as(const Json& id, const Json& req);
    void save_pdf(const Json& id, const std::string& token);
};

void Window::open(bool background, size_t index, ICoreWebView2Environment* environment) {
    WNDCLASSEXW cls{sizeof(cls)};
    cls.lpfnWndProc = route; cls.hInstance = instance_; cls.lpszClassName = window_class;
    cls.hIcon = LoadIconW(instance_,MAKEINTRESOURCEW(101));
    cls.hIconSm = cls.hIcon; cls.hCursor = LoadCursorW(nullptr,IDC_ARROW);
    cls.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
    if (!RegisterClassExW(&cls) && GetLastError() != ERROR_CLASS_ALREADY_EXISTS) fail_win("注册知简笔记窗口");
    POINT point{};
    GetCursorPos(&point);
    MONITORINFO monitor{sizeof(monitor)};
    GetMonitorInfoW(MonitorFromPoint(point,MONITOR_DEFAULTTOPRIMARY),&monitor);
    RECT work = monitor.rcWork;
    int dpi = GetDpiForSystem();
    int width = std::min<int>(MulDiv(1160,dpi,96),work.right-work.left-24);
    int height = std::min<int>(MulDiv(754,dpi,96),work.bottom-work.top-24);
    auto caption = viewer() ? path_.filename().native() + L" - 知简笔记" : std::wstring(L"知简笔记");
    int offset = static_cast<int>(index % 6) * MulDiv(24,dpi,96);
    auto hwnd = CreateWindowExW(0,window_class,caption.c_str(),WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN,
        work.left+std::min<int>((work.right-work.left-width)/2+offset,work.right-work.left-width),
        work.top+std::min<int>((work.bottom-work.top-height)/2+offset,work.bottom-work.top-height),
        width,height,nullptr,nullptr,instance_,this);
    if (!hwnd) fail_win("创建知简笔记窗口");
    worker_.start(hwnd_);
    // A forwarded file open must activate its own window, even when the
    // instance receiving WM_COPYDATA is minimized or hidden in the tray.
    if (!background) restore_window();
    if (!viewer()) {
        taskbar_created_ = RegisterWindowMessageW(L"TaskbarCreated");
        if (!add_tray() && background) ShowWindow(hwnd_,SW_SHOW);
        SetTimer(hwnd_,watch_timer,1400,nullptr);
    }
    try {
        if (environment) create_controller(environment);
        else start_browser();
    }
    catch (const std::exception& e) { startup_error(e.what()); }
}

LRESULT CALLBACK Window::route(HWND hwnd, UINT message, WPARAM wparam, LPARAM lparam) {
    auto* self = reinterpret_cast<Window*>(GetWindowLongPtrW(hwnd,GWLP_USERDATA));
    if (message == WM_NCCREATE) {
        self = static_cast<Window*>(reinterpret_cast<CREATESTRUCTW*>(lparam)->lpCreateParams);
        self->hwnd_ = hwnd;
        SetWindowLongPtrW(hwnd,GWLP_USERDATA,reinterpret_cast<LONG_PTR>(self));
    }
    return self ? self->window_proc(message,wparam,lparam) : DefWindowProcW(hwnd,message,wparam,lparam);
}

LRESULT Window::window_proc(UINT message, WPARAM wparam, LPARAM lparam) {
    if (taskbar_created_ && message == taskbar_created_) {
        tray_ = false;
        if (!add_tray() && !IsWindowVisible(hwnd_)) restore_window();
        return 0;
    }
    switch (message) {
        case WM_SIZE:
            if (wparam != SIZE_MINIMIZED) resize();
            set_browser_visible(wparam != SIZE_MINIMIZED && IsWindowVisible(hwnd_));
            return 0;
        case WM_DPICHANGED: {
            auto rect = reinterpret_cast<RECT*>(lparam);
            SetWindowPos(hwnd_,nullptr,rect->left,rect->top,rect->right-rect->left,rect->bottom-rect->top,SWP_NOZORDER|SWP_NOACTIVATE);
            return 0;
        }
        case WM_GETMINMAXINFO: {
            auto size = reinterpret_cast<MINMAXINFO*>(lparam);
            UINT dpi = GetDpiForWindow(hwnd_);
            size->ptMinTrackSize = {MulDiv(680,dpi ? dpi : 96,96),MulDiv(460,dpi ? dpi : 96,96)};
            return 0;
        }
        case WM_CLOSE:
            if (!quitting_) {
                if (!viewer() && add_tray()) {
                    set_browser_visible(false);
                    ShowWindow(hwnd_,SW_HIDE);
                } else {
                    exit_window();
                }
            }
            return 0;
        case WM_COMMAND:
            if (LOWORD(wparam) == tray_open) { restore_window(); return 0; }
            if (LOWORD(wparam) == tray_quit) { exit_window(); return 0; }
            break;
        case quit_window: DestroyWindow(hwnd_); return 0;
        case show_window:
            if (quitting_) return FALSE;
            if (viewer()) launch();
            else restore_window();
            return TRUE;
        case WM_COPYDATA: return enqueue_file(reinterpret_cast<const COPYDATASTRUCT*>(lparam));
        case notify_tray:
            if (LOWORD(lparam) == WM_CONTEXTMENU || LOWORD(lparam) == WM_RBUTTONUP) tray_menu();
            else if (LOWORD(lparam) == NIN_SELECT || LOWORD(lparam) == NIN_KEYSELECT || LOWORD(lparam) == WM_LBUTTONDBLCLK) restore_window();
            return 0;
        case notify_work:
            for (const auto& result : worker_.take())
                if (core_) core_->PostWebMessageAsJson(result.c_str());
            return 0;
        case WM_TIMER:
            if (wparam == watch_timer) {
                if (!tray_) add_tray();
                poll_changes();
            }
            return 0;
        case WM_DESTROY:
            KillTimer(hwnd_,watch_timer);
            remove_tray();
            SetWindowLongPtrW(hwnd_,GWLP_USERDATA,0);
            hwnd_ = nullptr;
            return 0;
    }
    return DefWindowProcW(hwnd_,message,wparam,lparam);
}

// Tell WebView2 when the host stops drawing. Leave scripts available for
// pending saves and the tray's normal close handshake, even while hidden.
void Window::set_browser_visible(bool visible) {
    if (!controller_ || !core_ || browser_visible_ == visible) return;
    if (SUCCEEDED(controller_->put_IsVisible(visible))) browser_visible_ = visible;
    ComPtr<ICoreWebView2_19> memory;
    if (SUCCEEDED(core_.As(&memory)))
        memory->put_MemoryUsageTargetLevel(visible ? COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_NORMAL
                                                  : COREWEBVIEW2_MEMORY_USAGE_TARGET_LEVEL_LOW);
}

void Window::resize() {
    if (!controller_ || !hwnd_ || IsIconic(hwnd_)) return;
    RECT rect{};
    GetClientRect(hwnd_,&rect);
    controller_->put_Bounds(rect);
}

bool Window::add_tray() {
    if (tray_) return true;
    NOTIFYICONDATAW icon{sizeof(icon)};
    icon.hWnd = hwnd_; icon.uID = 1; icon.uFlags = NIF_ICON | NIF_MESSAGE | NIF_TIP | NIF_SHOWTIP;
    icon.hIcon = LoadIconW(instance_,MAKEINTRESOURCEW(101));
    icon.uCallbackMessage = notify_tray;
    lstrcpynW(icon.szTip,L"知简笔记",ARRAYSIZE(icon.szTip));
    tray_ = Shell_NotifyIconW(NIM_ADD,&icon) != FALSE;
    if (tray_) { icon.uVersion = NOTIFYICON_VERSION_4; Shell_NotifyIconW(NIM_SETVERSION,&icon); }
    return tray_;
}
void Window::remove_tray() {
    if (!tray_) return;
    NOTIFYICONDATAW icon{sizeof(icon)};
    icon.hWnd = hwnd_; icon.uID = 1;
    Shell_NotifyIconW(NIM_DELETE,&icon);
    tray_ = false;
}
void Window::tray_menu() {
    POINT cursor{};
    GetCursorPos(&cursor);
    auto menu = CreatePopupMenu();
    if (!menu) return;
    AppendMenuW(menu,MF_STRING,tray_open,L"打开知简笔记");
    AppendMenuW(menu,MF_SEPARATOR,0,nullptr);
    AppendMenuW(menu,MF_STRING,tray_quit,L"退出");
    SetMenuDefaultItem(menu,tray_open,FALSE);
    SetForegroundWindow(hwnd_);
    TrackPopupMenu(menu,TPM_RIGHTBUTTON,cursor.x,cursor.y,0,hwnd_,nullptr);
    DestroyMenu(menu);
    PostMessageW(hwnd_,WM_NULL,0,0);
}
void Window::restore_window() {
    if (!IsWindowVisible(hwnd_)) ShowWindow(hwnd_,SW_SHOW);
    // The first ShowWindow call may inherit a minimized state from the launcher.
    if (IsIconic(hwnd_)) ShowWindow(hwnd_,SW_RESTORE);
    else if (!IsWindowVisible(hwnd_)) ShowWindow(hwnd_,SW_SHOW);
    set_browser_visible(true);
    if (!SetForegroundWindow(hwnd_)) BringWindowToTop(hwnd_);
    resize();
    poll_changes();
}
void Window::exit_window() {
    if (quitting_) return;
    quitting_ = true;
    if (ready_ && core_) post(Json{{"event","close"}});
    else PostMessageW(hwnd_,quit_window,0,0);
}

void Window::startup_error(std::string_view reason) {
    if (!hwnd_) return;
    restore_window();
    std::wstring message = L"无法打开知简笔记。请确认 Microsoft Edge WebView2 运行时可用。\n\n";
    try { message += wide(reason); } catch (...) {}
    MessageBoxW(hwnd_,message.c_str(),L"知简笔记",MB_OK | MB_ICONERROR);
    PostMessageW(hwnd_,quit_window,0,0);
}

void Window::start_browser() {
    auto data = data_folder(app_);
    auto temp = data / L"temp";
    fs::create_directories(temp);
    SetEnvironmentVariableW(L"TMP",temp.c_str()); SetEnvironmentVariableW(L"TEMP",temp.c_str());
    auto loader = data / L"runtime" / L"1.0.2903.40" / L"WebView2Loader.dll";
    fs::create_directories(loader.parent_path());
    auto package = resources_.get("WebView2Loader.dll");
    if (!package) throw std::runtime_error("离线包缺少 WebView2 Loader。");
    if (!fs::exists(loader) || read_file(loader) != *package) {
        try { atomic_write(loader,*package,fs::exists(loader)); }
        catch (const std::exception&) { if (!fs::exists(loader) || read_file(loader) != *package) throw; }
    }
    static HMODULE loader_ = LoadLibraryExW(loader.c_str(),nullptr,LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
    if (!loader_) fail_win("加载 WebView2");
    // WebView2 callbacks can outlive the window. Keep the loader mapped for this process.
    using Create = decltype(&CreateCoreWebView2EnvironmentWithOptions);
    auto create = reinterpret_cast<Create>(GetProcAddress(loader_,"CreateCoreWebView2EnvironmentWithOptions"));
    if (!create) fail_win("加载 WebView2 接口");
    ComPtr<ICoreWebView2EnvironmentOptions> options;
    options.Attach(new BrowserOptions);
    auto complete = listen<ICoreWebView2CreateCoreWebView2EnvironmentCompletedHandler>(
        [this](HRESULT hr, ICoreWebView2Environment* env) -> HRESULT {
            if (!hwnd_) return S_OK;
            try {
                checked(hr,"无法启动 WebView2");
                create_controller(env);
            } catch (const std::exception& e) { startup_error(e.what()); }
            return S_OK;
        });
    checked(create(nullptr,(data / L"WebView2").c_str(),options.Get(),complete.Get()),"无法初始化 WebView2");
}

void Window::create_controller(ICoreWebView2Environment* env) {
    environment_ = env;
    auto loaded = listen<ICoreWebView2CreateCoreWebView2ControllerCompletedHandler>(
        [this](HRESULT status, ICoreWebView2Controller* controller) -> HRESULT {
            try { checked(status,"无法创建编辑窗口"); attach_browser(controller); }
            catch (const std::exception& e) { startup_error(e.what()); }
            return S_OK;
        });
    checked(env->CreateCoreWebView2Controller(hwnd_,loaded.Get()),"无法创建编辑窗口");
}

void Window::attach_browser(ICoreWebView2Controller* controller) {
    controller_ = controller;
    checked(controller_->get_CoreWebView2(&core_),"无法获取编辑器");
    ComPtr<ICoreWebView2Settings> settings;
    if (SUCCEEDED(core_->get_Settings(&settings))) {
        settings->put_AreDevToolsEnabled(FALSE);
        settings->put_IsStatusBarEnabled(FALSE);
        settings->put_IsZoomControlEnabled(FALSE);
        settings->put_AreHostObjectsAllowed(FALSE);
        settings->put_AreDefaultScriptDialogsEnabled(FALSE);
        ComPtr<ICoreWebView2Settings3> keys;
        if (SUCCEEDED(settings.As(&keys))) keys->put_AreBrowserAcceleratorKeysEnabled(FALSE);
        ComPtr<ICoreWebView2Settings4> autofill;
        if (SUCCEEDED(settings.As(&autofill))) {
            autofill->put_IsPasswordAutosaveEnabled(FALSE); autofill->put_IsGeneralAutofillEnabled(FALSE);
        }
        ComPtr<ICoreWebView2Settings5> errors;
        if (SUCCEEDED(settings.As(&errors))) errors->put_IsBuiltInErrorPageEnabled(FALSE);
    }
    EventRegistrationToken token{};
    checked(core_->AddWebResourceRequestedFilter(L"*",COREWEBVIEW2_WEB_RESOURCE_CONTEXT_ALL),"无法载入离线资源");
    checked(core_->add_WebResourceRequested(listen<ICoreWebView2WebResourceRequestedEventHandler>(
        [this](ICoreWebView2*, ICoreWebView2WebResourceRequestedEventArgs* args) {
            resource(args); return S_OK;
        }).Get(),&token),"无法载入离线资源");
    checked(core_->add_WebMessageReceived(listen<ICoreWebView2WebMessageReceivedEventHandler>(
        [this](ICoreWebView2*, ICoreWebView2WebMessageReceivedEventArgs* args) {
            receive(args); return S_OK;
        }).Get(),&token),"无法连接笔记编辑器");
    core_->add_NavigationStarting(listen<ICoreWebView2NavigationStartingEventHandler>(
        [this](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) {
            auto url = com_string(args,&ICoreWebView2NavigationStartingEventArgs::get_Uri);
            auto page = url.substr(0,url.find(L'#'));
            bool accept = page == std::wstring(origin) + L"/index.html" && (!ready_ || url.find(L'#') != std::wstring::npos);
            return args->put_Cancel(!accept);
        }).Get(),&token);
    checked(core_->add_FrameNavigationStarting(listen<ICoreWebView2NavigationStartingEventHandler>(
        [](ICoreWebView2*, ICoreWebView2NavigationStartingEventArgs* args) {
            auto url = com_string(args,&ICoreWebView2NavigationStartingEventArgs::get_Uri);
            return args->put_Cancel(url != preview_frame);
        }).Get(),&token),"无法配置预览窗口");
    core_->add_NewWindowRequested(listen<ICoreWebView2NewWindowRequestedEventHandler>(
        [](ICoreWebView2*, ICoreWebView2NewWindowRequestedEventArgs* args) { return args->put_Handled(TRUE); }).Get(),&token);
    ComPtr<ICoreWebView2_4> downloads;
    if (SUCCEEDED(core_.As(&downloads))) downloads->add_DownloadStarting(listen<ICoreWebView2DownloadStartingEventHandler>(
        [](ICoreWebView2*, ICoreWebView2DownloadStartingEventArgs* args) { return args->put_Cancel(TRUE); }).Get(),&token);
    core_->add_DocumentTitleChanged(listen<ICoreWebView2DocumentTitleChangedEventHandler>(
        [this](ICoreWebView2* view, IUnknown*) {
            SetWindowTextW(hwnd_,com_string(view,&ICoreWebView2::get_DocumentTitle).c_str()); return S_OK;
        }).Get(),&token);
    core_->add_ProcessFailed(listen<ICoreWebView2ProcessFailedEventHandler>(
        [this](ICoreWebView2*, ICoreWebView2ProcessFailedEventArgs* args) {
            COREWEBVIEW2_PROCESS_FAILED_KIND kind{};
            if (SUCCEEDED(args->get_ProcessFailedKind(&kind)) &&
                (kind == COREWEBVIEW2_PROCESS_FAILED_KIND_BROWSER_PROCESS_EXITED || kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED))
                startup_error("编辑器已退出。重新打开知简笔记即可继续编辑已保存的笔记。");
            return S_OK;
        }).Get(),&token);
    core_->add_PermissionRequested(listen<ICoreWebView2PermissionRequestedEventHandler>(
        [](ICoreWebView2*, ICoreWebView2PermissionRequestedEventArgs* args) { return args->put_State(COREWEBVIEW2_PERMISSION_STATE_DENY); }).Get(),&token);
    resize();
    set_browser_visible(IsWindowVisible(hwnd_) && !IsIconic(hwnd_));
    checked(core_->Navigate((std::wstring(origin) + (viewer() ? L"/index.html#viewer" : L"/index.html")).c_str()),"无法打开笔记编辑器");
}

void Window::resource(ICoreWebView2WebResourceRequestedEventArgs* args) {
    ComPtr<ICoreWebView2WebResourceRequest> request;
    if (FAILED(args->get_Request(&request))) return;
    auto url = com_string(request.Get(),&ICoreWebView2WebResourceRequest::get_Uri);
    auto method = com_string(request.Get(),&ICoreWebView2WebResourceRequest::get_Method);
    const auto base = std::wstring(origin) + L"/";
    bool local = url.starts_with(base) && method == L"GET";
    std::shared_ptr<const std::string> bytes;
    std::string path;
    const bool preview = url == preview_frame && method == L"GET";
    if (preview) {
        // Only serve a fixed shell here. The opaque frame is never a source
        // accepted by receive(), and has no notebook or filesystem routes.
        path = "preview.html";
        try { bytes = resources_.get(path); } catch (const std::exception&) {}
    } else if (local) {
        try {
            path = percent_decode(utf8(std::wstring_view(url).substr(base.size(),url.find_first_of(L"?#",base.size()) - base.size())));
            if (path == "index.html" || path == "ui.css" || path == "favicon.ico" || path.ends_with(".js") || path.starts_with("vditor/"))
                bytes = resources_.get(path);
            if (!bytes) {
                COREWEBVIEW2_WEB_RESOURCE_CONTEXT type{};
                if (SUCCEEDED(args->get_ResourceContext(&type)) && type == COREWEBVIEW2_WEB_RESOURCE_CONTEXT_IMAGE) {
                    fs::path file;
                    if (auto external = mounted_file(path)) {
                        file = external->storage->resolve_image(path.substr(external->prefix().size()));
                    } else if (!viewer() && !path.starts_with("external/") &&
                        !com_string(core_.Get(),&ICoreWebView2::get_Source).starts_with(base + L"external/")) {
                        file = book_->resolve_image(path.starts_with("library/") ? path.substr(8) : path);
                    }
                    if (!file.empty()) bytes = std::make_shared<const std::string>(read_file(file));
                }
            }
        } catch (const std::exception&) {}
    }
    ComPtr<ICoreWebView2WebResourceResponse> response;
    if (bytes && bytes->size() <= UINT_MAX) {
        ComPtr<IStream> stream;
        stream.Attach(SHCreateMemStream(reinterpret_cast<const BYTE*>(bytes->data()),static_cast<UINT>(bytes->size())));
        std::wstring headers = std::wstring(L"Content-Type: ") + mime_type(path) +
            L"\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff";
        if (preview) headers +=
            L"\r\nContent-Security-Policy: sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; "
            L"style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; "
            L"form-action 'none'; base-uri 'none'; frame-ancestors https://jianjian.invalid"
            L"\r\nReferrer-Policy: no-referrer";
        environment_->CreateWebResourceResponse(stream.Get(),200,L"OK",headers.c_str(),&response);
    } else environment_->CreateWebResourceResponse(nullptr,local ? 404 : 403,local ? L"Not Found" : L"Forbidden",L"",&response);
    if (response) args->put_Response(response.Get());
}

void Window::close_watch() {
    if (watch_ != INVALID_HANDLE_VALUE) FindCloseChangeNotification(watch_);
    watch_ = INVALID_HANDLE_VALUE;
}
void Window::start_watch() {
    close_watch();
    watch_ = FindFirstChangeNotificationW(book_->folder().c_str(),TRUE,
        FILE_NOTIFY_CHANGE_FILE_NAME | FILE_NOTIFY_CHANGE_DIR_NAME | FILE_NOTIFY_CHANGE_LAST_WRITE);
    std::error_code ec;
    order_time_ = fs::last_write_time(book_->order_file(),ec);
}
void Window::poll_changes() {
    if (viewer() || !ready_ || !core_ || !IsWindowVisible(hwnd_) || IsIconic(hwnd_)) return;
    bool changed = false;
    if (watch_ != INVALID_HANDLE_VALUE && WaitForSingleObject(watch_,0) == WAIT_OBJECT_0) {
        changed = true;
        if (!FindNextChangeNotification(watch_)) close_watch();
    }
    std::error_code ec;
    auto time = fs::last_write_time(book_->order_file(),ec);
    if (time != order_time_) { order_time_ = time; changed = true; }
    if (changed) post(Json{{"event","libraryChanged"}});
}

void Window::post(const Json& message) {
    if (core_ && hwnd_) core_->PostWebMessageAsJson(web_message(message).c_str());
}
void Window::answer(const Json& id, Json data) { post({{"id",id},{"ok",true},{"data",std::move(data)}}); }
void Window::error(const Json& id, const std::string& message) { post({{"id",id},{"ok",false},{"error",message}}); }

void Window::receive(ICoreWebView2WebMessageReceivedEventArgs* args) {
    auto url = com_string(args,&ICoreWebView2WebMessageReceivedEventArgs::get_Source);
    auto base = std::wstring(origin) + L"/";
    auto page = url.substr(0,url.find(L'#'));
    const bool known_path = page == base + L"index.html" || (page.ends_with(L"/index.html") &&
        page.starts_with(base) && (page.starts_with(base + L"library/") ||
            mounted_file(utf8(std::wstring_view(page).substr(base.size())))));
    if (!known_path) return;
    auto req = Json::parse(utf8(com_string(args,&ICoreWebView2WebMessageReceivedEventArgs::get_WebMessageAsJson)),nullptr,false);
    if (!req.is_object() || !req.contains("id") || !req["id"].is_number_integer()) return;
    auto id = req.at("id");
    try { dispatch(id,std::move(req)); } catch (const std::exception& e) { error(id,e.what()); }
}

bool Window::enqueue_file(const COPYDATASTRUCT* transfer) {
    if (quitting_ || !transfer || transfer->dwData != open_file_message || !transfer->lpData ||
        transfer->cbData < sizeof(wchar_t) * 2 || transfer->cbData > sizeof(wchar_t) * 32768 ||
        transfer->cbData % sizeof(wchar_t)) return false;
    const auto data = static_cast<const wchar_t*>(transfer->lpData);
    const std::wstring_view path(data,transfer->cbData / sizeof(wchar_t) - 1);
    if (data[path.size()] || path.find(L'\0') != std::wstring_view::npos) return false;
    try {
        fs::path file(path);
        if (!file.is_absolute()) return false;
        file = absolute_path(file);
        launch(std::move(file));
        return true;
    } catch (const std::exception&) { return false; }
}

std::shared_ptr<OpenFile> Window::mounted_file(std::string_view path) const {
    return file_ && path.starts_with(file_->prefix()) ? file_ : nullptr;
}

std::shared_ptr<OpenFile> Window::file_for(const Json& req) const {
    auto token = text_field(req,"external");
    if (!viewer() && token.empty()) return {};
    if (!file_ || token != file_->token) throw std::runtime_error("请重新打开此文件。");
    return file_;
}

void Window::dispatch(const Json& id, Json req) {
    const auto action = text_field(req,"action");
    auto book = book_;
    if (action == "init") {
        if (ready_) throw std::runtime_error("窗口已初始化。");
        ready_ = true;
        if (viewer()) {
            if (!Notebook::supports(path_)) throw std::runtime_error("请选择 .md 或 .markdown 文件。");
            auto root = path_.parent_path();
            try {
                auto library = preferred_library(app_);
                if (inside_path(library,path_)) root = library;
            } catch (const std::exception&) {
                // A missing or unreadable library preference must not block a local document.
            }
            auto storage = std::make_shared<Notebook>(app_,root);
            file_ = std::make_shared<OpenFile>(OpenFile{path_,storage,unique_id(),storage->key_of(path_)});
            worker_.submit(id,[this,file=file_] {
                auto note = file->storage->open(file->key,[&](std::string_view bytes) {
                    // Decode a complete prefix only. The editor always receives the
                    // authoritative encoding, version and text from the full read.
                    auto end = std::min<size_t>(bytes.size(),12 * 1024);
                    const bool utf16 = bytes.starts_with("\xff\xfe") || bytes.starts_with("\xfe\xff");
                    if (!utf16) {
                        while (end && end < bytes.size() && (bytes[end] & 0xc0) == 0x80) --end;
                        auto newline = bytes.substr(0,end).rfind('\n');
                        if (newline != bytes.npos && newline >= 1024) end = newline + 1;
                    }
                    try {
                        const auto prefix = TextFile::decode(bytes.substr(0,end));
                        worker_.publish(web_message({{"event","preview"},{"text",prefix.body},
                            {"external",file->token},{"folder",parent_key(file->key)},
                            {"title",utf8(file->path.stem().native())}}));
                    } catch (const std::exception&) {
                        // A partial GB18030 or UTF-16 character can straddle the cut.
                    }
                });
                note["external"] = file->token;
                note["filePath"] = utf8(file->path.native());
                auto& body = note.at("text").get_ref<std::string&>();
                if (body.size() > 128 * 1024) {
                    stream_.body = std::move(body);
                    stream_.take(note,128 * 1024);
                }
                Json result;
                result["file"] = std::move(note);
                return result;
            });
        } else {
            start_watch();
            worker_.submit(id,[book,app=app_,warning=std::move(warning_)] {
                return Json{{"library",library_state(app,*book)},{"warning",warning}};
            });
        }
        return;
    }
    if (viewer()) {
        if (action == "readMore") {
            worker_.submit(id,[this] {
                Json chunk;
                stream_.take(chunk,384 * 1024);
                return chunk;
            });
            return;
        }
        if (action == "closeWindow") { PostMessageW(hwnd_,WM_CLOSE,0,0); answer(id,nullptr); return; }
        if (action != "closed" && action != "saveFile" && action != "saveAs" && action != "writePdf" &&
            action != "cancelPdf" && action != "pickFile" && action != "copyText" && action != "openLink" &&
            action != "folder" && action != "image" && action != "previewStyle")
            throw std::runtime_error("独立文档窗口不支持笔记库操作。");
    }
    if (action == "getAppSettings") {
        answer(id,{{"startAtSignIn",starts_at_sign_in()},{"markdownDefault",is_markdown_default()}});
        return;
    }
    if (action == "setStartAtSignIn") {
        const bool enabled = req.at("enabled").get<bool>();
        set_start_at_sign_in(enabled);
        answer(id,enabled);
        return;
    }
    if (action == "openMarkdownDefaults") { open_markdown_defaults(hwnd_); answer(id,nullptr); return; }
    if (action == "pickFile") {
        auto selected = choose(hwnd_,viewer() ? path_.parent_path() : book->folder(),L"打开 Markdown 文件",false,false,{},true);
        for (auto& path : selected.files) launch(std::move(path));
        answer(id,nullptr);
        return;
    }
    if (action == "saveFile") {
        auto file = file_for(req);
        if (!file) throw std::runtime_error("请重新打开此文件。");
        worker_.submit(id,[file,fields=file->fields(std::move(req))] { return file->storage->save(fields,false); });
        return;
    }
    if (action == "chooseLibrary") {
        auto choice = choose(hwnd_,book->folder(),L"选择笔记库",false,true);
        if (choice.path.empty()) { answer(id,nullptr); return; }
        auto next = std::make_shared<Notebook>(app_,choice.path);
        auto state = library_state(app_,*next);
        remember_library(app_,*next);
        book_ = std::move(next);
        start_watch();
        answer(id,std::move(state));
        return;
    }
    if (action == "copyText") { copy_text(hwnd_,text_field(req,"text")); answer(id,nullptr); return; }
    if (action == "openLink") { open_link(hwnd_,text_field(req,"text")); answer(id,nullptr); return; }
    if (action == "folder") {
        auto folder = viewer() ? path_.parent_path() : book->folder();
        if (auto file = file_for(req)) {
            folder = file->path.parent_path();
            const int up = req.value("up",0);
            if (up < 0) throw std::runtime_error("文件夹位置无效。");
            for (int step = 0; step < up; ++step) {
                auto parent = folder.parent_path();
                if (parent.empty() || parent == folder) throw std::runtime_error("文件夹位置无效。");
                folder = std::move(parent);
            }
        }
        if (reinterpret_cast<INT_PTR>(ShellExecuteW(hwnd_,L"open",folder.c_str(),nullptr,nullptr,SW_SHOWNORMAL)) <= 32)
            throw std::runtime_error("无法在资源管理器中打开文件夹。");
        answer(id,nullptr); return;
    }
    if (action == "closed") {
        if (quitting_ && req.value("ok",false)) PostMessageW(hwnd_,quit_window,0,0);
        else { quitting_ = false; restore_window(); }
        answer(id,nullptr); return;
    }
    if (action == "saveAs") { save_as(id,req); return; }
    if (action == "writePdf") { save_pdf(id,text_field(req,"version")); return; }
    if (action == "cancelPdf") {
        if (pdf_token_ == text_field(req,"version")) { pdf_path_.clear(); pdf_token_.clear(); }
        answer(id,nullptr); return;
    }
    if (action == "previewStyle") {
        auto file = file_for(req);
        worker_.submit(id,[book,file,req=std::move(req)] {
            const auto folder = file ? parent_key(file->key) : text_field(req,"folder");
            return Json((file ? file->storage : book)->preview_style(folder,text_field(req,"href"),bool(file)));
        });
        return;
    }
    if (action == "image") {
        auto file = file_for(req);
        worker_.submit(id,[book,file,req=std::move(req)] {
            auto bytes = clipboard_image(text_field(req,"text"));
            auto mime = text_field(req,"mime");
            return file ? file->storage->save_image(bytes,mime,file->key) : book->save_image(bytes,mime);
        });
        return;
    }
    fs::path input;
    if (action == "import" || action == "importFolder") {
        bool folder = action == "importFolder";
        input = choose(hwnd_,book->folder(),folder ? L"导入 Markdown 文件夹" : L"导入 Markdown 笔记",false,folder).path;
        if (input.empty()) { answer(id,nullptr); return; }
    }
    worker_.submit(id,[book,req=std::move(req),action,input]() mutable -> Json {
        auto key = text_field(req,"key"), folder = text_field(req,"folder");
        if (action == "library") return book->index();
        if (action == "sortFolder") { book->sort_folder(folder,text_field(req,"by")); return book->index(); }
        if (action == "open") return book->open(key);
        if (action == "cloneNote") return book->clone_note(key);
        if (action == "save") return book->save(req);
        if (action == "move") return book->move(req);
        if (action == "createFolder") return book->create_folder(folder,text_field(req,"title"));
        if (action == "removeFolder") { book->remove_folder(key); return nullptr; }
        if (action == "deleteNote") return book->delete_note(key,text_field(req,"version"));
        if (action == "trashList") return book->list_trash();
        if (action == "trashRead") return book->read_trash(text_field(req,"archive"));
        if (action == "trashRestore" || action == "trashPurge")
            return book->change_trash(req.value("archives",Json::array()),action == "trashRestore");
        if (action == "moveFolder" || action == "moveNote") {
            req["kind"] = action == "moveFolder" ? "folder" : "note";
            auto moved = book->move(req);
            return moved.at(action == "moveFolder" ? "key" : "file");
        }
        if (action == "import") return book->import_file(input,folder);
        if (action == "importFolder") return book->import_folder(input,folder);
        throw std::runtime_error("无法识别知简笔记操作。");
    });
}

void Window::save_as(const Json& id, const Json& req) {
    auto file = file_for(req);
    auto picked = choose(hwnd_,file ? file->path.parent_path() : book_->folder(),L"另存为",true,false,
        Notebook::safe_title(text_field(req,"title"),text_field(req,"text")));
    auto path = picked.path;
    if (path.empty()) { answer(id,nullptr); return; }
    auto ext = folded(path.extension().native());
    if (ext != L".PDF" && ext != L".MD" && ext != L".MARKDOWN") {
        ext = picked.filter == 2 ? L".PDF" : L".MD";
        path += picked.filter == 2 ? L".pdf" : L".md";
        if (fs::exists(path) && MessageBoxW(hwnd_,L"是否替换已有文件？",L"知简笔记",MB_YESNO | MB_ICONQUESTION | MB_DEFBUTTON2) != IDYES) {
            answer(id,nullptr); return;
        }
    }
    if (ext == L".PDF") {
        pdf_path_ = path; pdf_token_ = unique_id(); pdf_replace_ = fs::exists(path);
        answer(id,{{"format","pdf"},{"token",pdf_token_}});
    } else if (ext == L".MD" || ext == L".MARKDOWN") {
        auto fields = file ? file->fields(req) : req;
        worker_.submit(id,[book=file ? file->storage : book_,fields=std::move(fields),path,replace=fs::exists(path),standalone=bool(file)] {
            return book->export_markdown(fields,path,replace,standalone);
        });
    } else throw std::runtime_error("请选择 .md 或 .pdf 文件。");
}

void Window::save_pdf(const Json& id, const std::string& token) {
    if (pdf_path_.empty() || pdf_token_ != token || print_pending_) throw std::runtime_error("请重新选择 PDF 保存位置。");
    auto path = std::exchange(pdf_path_,fs::path());
    pdf_token_.clear();
    ComPtr<ICoreWebView2Environment6> print_environment;
    ComPtr<ICoreWebView2_16> print_view;
    ComPtr<ICoreWebView2PrintSettings> settings;
    checked(environment_.As(&print_environment),"当前 WebView2 运行时不支持 PDF 导出");
    checked(core_.As(&print_view),"当前 WebView2 运行时不支持 PDF 导出");
    checked(print_environment->CreatePrintSettings(&settings),"无法设置 PDF 页面");
    settings->put_PageWidth(210 / 25.4); settings->put_PageHeight(297 / 25.4);
    settings->put_MarginLeft(16 / 25.4); settings->put_MarginRight(16 / 25.4);
    settings->put_MarginTop(16 / 25.4); settings->put_MarginBottom(16 / 25.4);
    settings->put_ShouldPrintHeaderAndFooter(FALSE); settings->put_ShouldPrintBackgrounds(TRUE);
    auto done = listen<ICoreWebView2PrintToPdfStreamCompletedHandler>([this,id,path,replace=pdf_replace_](HRESULT status,IStream* stream) {
        print_pending_ = false;
        try {
            checked(status,"无法生成 PDF");
            if (!stream) throw std::runtime_error("没有生成 PDF 页面。");
            std::string data;
            std::array<char,65536> buffer;
            ULONG count = 0;
            do {
                checked(stream->Read(buffer.data(),static_cast<ULONG>(buffer.size()),&count),"无法读取 PDF");
                data.append(buffer.data(),count);
            } while (count);
            if (!data.starts_with("%PDF-")) throw std::runtime_error("没有生成 PDF 页面。");
            worker_.submit(id,[path,replace,data=std::move(data)] { atomic_write(path,data,replace); return Json(); });
        } catch (const std::exception& e) { error(id,e.what()); }
        return S_OK;
    });
    checked(print_view->PrintToPdfStream(settings.Get(),done.Get()),"无法生成 PDF");
    print_pending_ = true;
}
}

int run_window(HINSTANCE instance, const fs::path& app, std::vector<fs::path> files, bool background) {
    for (auto& path : files) path = absolute_path(path);
    Handle mutex(CreateMutexW(nullptr,TRUE,desktop_mutex));
    auto status = GetLastError();
    if (!mutex) fail_win("检查知简笔记实例",status);
    if (status == ERROR_ALREADY_EXISTS) {
        if (background) return 0;
        const auto finish = GetTickCount64() + 8000;
        bool acquired = false;
        size_t forwarded = 0;
        while (GetTickCount64() < finish) {
            auto waiting = WaitForSingleObject(mutex,0);
            if (waiting == WAIT_OBJECT_0 || waiting == WAIT_ABANDONED) { acquired = true; break; }
            auto window = FindWindowW(window_class,nullptr);
            if (!window) window = FindWindowW(old_window_class,nullptr);
            if (window) {
                DWORD owner = 0;
                GetWindowThreadProcessId(window,&owner);
                if (owner) AllowSetForegroundWindow(owner);
                DWORD_PTR accepted = 0;
                if (files.empty()) {
                    if (SendMessageTimeoutW(window,show_window,0,0,SMTO_BLOCK|SMTO_ABORTIFHUNG,1000,&accepted) && accepted) return 0;
                } else {
                    while (forwarded < files.size()) {
                        const auto& filename = files[forwarded].native();
                        if (filename.size() >= 32768) throw std::runtime_error("文件路径过长。");
                        COPYDATASTRUCT message{open_file_message,static_cast<DWORD>((filename.size()+1)*sizeof(wchar_t)),
                            const_cast<wchar_t*>(filename.c_str())};
                        accepted = 0;
                        if (!SendMessageTimeoutW(window,WM_COPYDATA,0,reinterpret_cast<LPARAM>(&message),
                            SMTO_BLOCK|SMTO_ABORTIFHUNG,1000,&accepted) || !accepted) break;
                        ++forwarded;
                    }
                    if (forwarded == files.size()) return 0;
                }
            }
            Sleep(80);
        }
        if (!acquired) throw std::runtime_error("知简笔记窗口暂时未响应，请稍后再打开。");
    }
    struct Unlock { HANDLE mutex; ~Unlock() { ReleaseMutex(mutex); } } unlock{mutex};
    Resources resources(instance);
    std::vector<std::shared_ptr<Window>> windows;
    if (files.empty()) launches.emplace_back();
    for (auto& path : files) launches.push_back(std::move(path));
    MSG message{};
    for (;;) {
        std::erase_if(windows,[](const auto& window) { return !window->alive(); });
        while (!launches.empty()) {
            auto path = std::move(launches.front());
            launches.pop_front();
            auto existing = std::ranges::find_if(windows,[&](const auto& window) { return window->matches(path); });
            if (existing != windows.end()) {
                (*existing)->restore_window();
                continue;
            }
            auto warm = std::ranges::find_if(windows,[](const auto& w) { return w->environment() != nullptr; });
            auto window = std::make_shared<Window>(instance,app,std::move(path),resources);
            window->open(background && !window->viewer(),windows.size(),
                         warm == windows.end() ? nullptr : (*warm)->environment());
            windows.push_back(std::move(window));
            background = false;
        }
        if (windows.empty() || GetMessageW(&message,nullptr,0,0) <= 0) break;
        TranslateMessage(&message);
        DispatchMessageW(&message);
    }
    return static_cast<int>(message.wParam);
}
}
