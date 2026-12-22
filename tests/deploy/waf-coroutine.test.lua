-- Run with the deployed LuaJIT or resty: <runner> this-file adapter-path fixture-path
local adapter = assert(arg[1], "adapter path required")
local fixture = assert(arg[2], "yielding fixture path required")
local native_loadfile = loadfile
local native_dofile = dofile
local scans = 0
package.loaded.lib = { post_check = function() scans = scans + 1 end }
_G.ngx = { var = { host = "aimo.example.com" }, req = { get_method = function() return "POST" end } }
loadfile = function(path)
    assert(path == "/usr/local/openresty/1pwaf/waf.lua")
    return native_loadfile(fixture)
end
dofile = function(path)
    assert(path == "/usr/local/openresty/1pwaf/waf.lua")
    return native_dofile(fixture)
end
local run = coroutine.create(assert(native_loadfile(adapter)))
local ok, value = coroutine.resume(run)
assert(ok, value)
assert(value == "waiting-for-request-body")
assert(coroutine.status(run) == "suspended")
ok, value = coroutine.resume(run)
assert(ok, value)
assert(coroutine.status(run) == "dead")
assert(scans == 1)
print("WAF body read suspended and resumed successfully; original POST scan retained.")
