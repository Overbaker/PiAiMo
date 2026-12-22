-- 1Panel/OpenResty adapter for AiMo's opaque, ticket-authorized upload body.
-- Install only as aimo.example.com's access_by_lua_file; retain the original WAF.
local lib = require("lib")
if not lib.aimo_binary_upload_body_adapter then
    local original = assert(lib.post_check, "WAF post_check is required")
    lib.post_check = function(...)
        local length = tonumber(ngx.var.content_length)
        local authorization = ngx.var.http_authorization or ""
        local upload_path = [[^/api/v1/uploads/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/content$]]
        if ngx.var.host == "aimo.example.com"
            and ngx.req.get_method() == "PUT"
            and ngx.var.content_type == "application/octet-stream"
            and not ngx.var.args
            and length and length > 0 and length <= 134217728
            and authorization:match("^Bearer [A-Za-z0-9_-]+$")
            and ngx.re.find(ngx.var.uri, upload_path, "jo") then
            -- The app verifies the secret ticket, identity, expiry, byte limit and hash.
            -- These bytes are a stored artifact, never JSON/form fields or executable input.
            return
        end
        return original(...)
    end
    lib.aimo_binary_upload_body_adapter = true
end
-- Invoke a Lua closure so request-body reads may yield; dofile creates a C boundary.
local run_waf = assert(loadfile("/usr/local/openresty/1pwaf/waf.lua"))
run_waf()
