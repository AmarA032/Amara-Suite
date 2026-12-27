#include <windows.h>
#include <shobjidl.h>
#include <shlwapi.h>
#include <wrl/client.h>
#include <new>
#include <string>

using Microsoft::WRL::ComPtr;
static HMODULE module;
static LONG objects;
static const CLSID commandId = {0x884f05d8,0x38a1,0x4b9d,{0xbd,0xbf,0x3e,0x81,0xbe,0x65,0xaa,0x97}};

BOOL WINAPI DllMain(HINSTANCE dll, DWORD reason, LPVOID) {
    if (reason == DLL_PROCESS_ATTACH) module = dll;
    return TRUE;
}

static std::wstring executable() {
    wchar_t file[32768];
    DWORD length = GetModuleFileNameW(module, file, ARRAYSIZE(file));
    if (!length || length == ARRAYSIZE(file)) return {};
    std::wstring path(file, length);
    return path.substr(0, path.find_last_of(L'\\')+1) + L"amara-suite.exe";
}

template<typename Interface>
class Object : public Interface {
    LONG refs = 1;
public:
    Object() { InterlockedIncrement(&objects); }
    virtual ~Object() { InterlockedDecrement(&objects); }
    HRESULT STDMETHODCALLTYPE QueryInterface(REFIID iid, void** out) override {
        if (!out) return E_POINTER;
        *out = nullptr;
        if (iid != IID_IUnknown && iid != __uuidof(Interface)) return E_NOINTERFACE;
        *out = static_cast<Interface*>(this);
        AddRef();
        return S_OK;
    }
    ULONG STDMETHODCALLTYPE AddRef() override { return InterlockedIncrement(&refs); }
    ULONG STDMETHODCALLTYPE Release() override {
        LONG n = InterlockedDecrement(&refs);
        if (!n) delete this;
        return n;
    }
};

class SendToAmara final : public Object<IExplorerCommand> {
public:
    HRESULT STDMETHODCALLTYPE GetTitle(IShellItemArray*, LPWSTR* title) override {
        return SHStrDupW(PRIMARYLANGID(GetUserDefaultUILanguage()) == LANG_TURKISH ?
            L"Amara’ya gönder" : L"Send to Amara", title);
    }
    HRESULT STDMETHODCALLTYPE GetIcon(IShellItemArray*, LPWSTR* icon) override {
        try { return SHStrDupW((executable()+L",0").c_str(), icon); }
        catch (...) { return E_OUTOFMEMORY; }
    }
    HRESULT STDMETHODCALLTYPE GetToolTip(IShellItemArray*, LPWSTR* tip) override { *tip = nullptr; return E_NOTIMPL; }
    HRESULT STDMETHODCALLTYPE GetCanonicalName(GUID* name) override { *name = commandId; return S_OK; }
    HRESULT STDMETHODCALLTYPE GetState(IShellItemArray* files, BOOL, EXPCMDSTATE* state) override {
        DWORD count = 0;
        *state = files && SUCCEEDED(files->GetCount(&count)) && count == 1 ? ECS_ENABLED : ECS_HIDDEN;
        return S_OK;
    }
    HRESULT STDMETHODCALLTYPE Invoke(IShellItemArray* files, IBindCtx*) override {
        if (!files) return E_INVALIDARG;
        ComPtr<IShellItem> item;
        HRESULT hr = files->GetItemAt(0, &item);
        if (FAILED(hr)) return hr;
        PWSTR path = nullptr;
        hr = item->GetDisplayName(SIGDN_FILESYSPATH, &path);
        if (FAILED(hr)) return hr;
        try {
            const auto exe = executable();
            if (exe.empty()) hr = E_FAIL;
            else {
                std::wstring command = L"\"" + exe + L"\" \"" + path + L"\"";
                STARTUPINFOW startup = {sizeof(startup)};
                PROCESS_INFORMATION child = {};
                if (CreateProcessW(exe.c_str(), command.data(), nullptr, nullptr, FALSE,
                                   0, nullptr, nullptr, &startup, &child)) {
                    CloseHandle(child.hThread);
                    CloseHandle(child.hProcess);
                } else hr = HRESULT_FROM_WIN32(GetLastError());
            }
        } catch (...) { hr = E_OUTOFMEMORY; }
        CoTaskMemFree(path);
        return hr;
    }
    HRESULT STDMETHODCALLTYPE GetFlags(EXPCMDFLAGS* flags) override { *flags = ECF_DEFAULT; return S_OK; }
    HRESULT STDMETHODCALLTYPE EnumSubCommands(IEnumExplorerCommand** out) override { *out=nullptr; return E_NOTIMPL; }
};

template<class T> HRESULT instance(REFIID iid, void** out) {
    T* obj = new(std::nothrow) T;
    if (!obj) return E_OUTOFMEMORY;
    HRESULT hr = obj->QueryInterface(iid, out);
    obj->Release();
    return hr;
}
class Factory final : public Object<IClassFactory> {
public:
    HRESULT STDMETHODCALLTYPE CreateInstance(IUnknown* outer, REFIID iid, void** out) override {
        if (outer) return CLASS_E_NOAGGREGATION;
        return instance<SendToAmara>(iid, out);
    }
    HRESULT STDMETHODCALLTYPE LockServer(BOOL lock) override {
        if (lock) InterlockedIncrement(&objects); else InterlockedDecrement(&objects);
        return S_OK;
    }
};
STDAPI DllGetClassObject(REFCLSID cls, REFIID iid, void** out) {
    if (cls != commandId) return CLASS_E_CLASSNOTAVAILABLE;
    return instance<Factory>(iid, out);
}
STDAPI DllCanUnloadNow() {
    return InterlockedCompareExchange(&objects,0,0)==0 ? S_OK : S_FALSE;
}
