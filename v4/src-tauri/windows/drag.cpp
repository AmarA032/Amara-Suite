#include <windows.h>
#include <shlobj.h>
#include <shobjidl.h>
#include <wrl/client.h>

using Microsoft::WRL::ComPtr;

// Use the Explorer data object (CF_HDROP etc). Never allow a target to move the original.
extern "C" HRESULT amara_drag(HWND owner, const wchar_t* path) {
    if (!(GetAsyncKeyState(VK_LBUTTON) & 0x8000)) return S_FALSE;
    HRESULT hr = OleInitialize(nullptr);
    if (FAILED(hr)) return hr;
    {
        ComPtr<IShellItem> item;
        ComPtr<IDataObject> data;
        hr = SHCreateItemFromParsingName(path, nullptr, IID_PPV_ARGS(&item));
        if (SUCCEEDED(hr)) hr = item->BindToHandler(nullptr, BHID_DataObject, IID_PPV_ARGS(&data));
        DWORD effect = 0;
        if (SUCCEEDED(hr)) hr = SHDoDragDrop(owner, data.Get(), nullptr, DROPEFFECT_COPY, &effect);
    }
    OleUninitialize();
    return hr;
}
