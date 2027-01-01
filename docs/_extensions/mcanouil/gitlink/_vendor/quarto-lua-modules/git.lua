--- MC Git - Git repository utilities for Quarto Lua filters and shortcodes
--- @module "git"
--- @license MIT
--- @copyright 2026 Mickaël Canouil
--- @author Mickaël Canouil

local M = {}

--- Load a sibling module from the same directory as this file.
--- @param filename string The sibling module filename (e.g., 'string.lua')
--- @return table The loaded module
local function load_sibling(filename)
  local name = filename:gsub('%.lua$', '')
  local source = debug.getinfo(1, 'S').source:sub(2)
  local dir = source:match('(.*[/\\])') or ''
  -- Outside a Quarto filter, which adds a searcher for absolute paths,
  -- `require` reads each dot of a module name as a directory separator, so
  -- it cannot load from a path such as `.worktrees/` or `../`. The module is
  -- kept under the key that `require` uses, so a consumer that requires it
  -- shares the same instance.
  local key = dir .. name
  if package.loaded[key] == nil then
    package.loaded[key] = dofile(dir .. filename)
  end
  return package.loaded[key]
end

local engine = load_sibling('engine.lua')
local str = load_sibling('string.lua')

-- ============================================================================
-- GIT REPOSITORY UTILITIES
-- ============================================================================

--- Check if a string is empty or nil
--- @param s string|nil The string to check
--- @return boolean true if the string is nil or empty
local function is_empty(s)
  return s == nil or s == ''
end

--- Schemes of a remote address that name a host.
--- @type table<string, boolean>
local REMOTE_SCHEMES = { http = true, https = true, ssh = true, git = true, ['git+ssh'] = true, ['ssh+git'] = true }

--- Read the repository path from a git remote address.
--- Accepts `scheme://[user[:password]@]host[:port]/path` and the SSH short form
--- `[user@]host:path`, each with or without `.git` and a final slash.
--- The path is kept whole, so a GitLab subgroup stays in it.
--- A local path, a host with a single name after it, and any other text give
--- nil. The address is never returned, as it can hold a password or a token.
--- @param url string|nil The remote address, as `git remote get-url` prints it
--- @return string|nil The repository path (e.g., "owner/repo")
--- @usage local repo = M.parse_remote_url('git@github.com:owner/repo.git')
function M.parse_remote_url(url)
  if is_empty(url) then
    return nil
  end
  url = str.trim(url)

  local path
  local scheme, rest = url:match('^(%a[%w+.-]*)://(.*)$')
  if scheme then
    if not REMOTE_SCHEMES[scheme:lower()] then
      return nil
    end
    path = rest:match('^[^/]+/(.*)$')
  else
    -- An IPv6 host is in brackets and holds colons of its own.
    local host, after = url:match('^([^/:%[]*%[[^/%]]*%]):(.*)$')
    if not host then
      host, after = url:match('^([^/:]+):(.*)$')
    end
    -- As git does on Windows, read a single letter as a drive, not as a host.
    if not host or host:match('^%a$') then
      return nil
    end
    path = after
  end
  if not path then
    return nil
  end

  path = path:match('^/*(.-)/*$'):gsub('%.git$', ''):gsub('/+$', '')

  -- `@` and `:` are in no repository name, but are in an address that was
  -- split at the wrong place, where part of a password would be in the path.
  if not path:match('/') or path:match('//') or path:match('[%s\\@:?#]') then
    return nil
  end
  return path
end

--- Get repository name from git remote origin URL
--- Reads the remote of the repository that holds the document being rendered.
--- Quarto 2 keeps the working directory of the process, so git runs in
--- `engine.document_dir()`, and in the working directory only when that gives
--- no directory and no reason. With a reason, the working directory can be in
--- another repository, so there is no name to give.
--- Engine status: by design (q2).
--- Reason: q2 renders pages in parallel, so it never changes the working directory of the process.
--- Upstream: https://github.com/quarto-dev/q2/blob/84d1e0d76/crates/pampa/src/lua/process_view.rs#L5-L10
--- @return string|nil The repository path (see `parse_remote_url`) or nil if not found
--- @usage local repo = M.get_repository()
function M.get_repository()
  local is_windows = package.config:sub(1, 1) == '\\'
  local dir, reason = engine.document_dir()
  if reason then
    return nil
  end
  local git = 'git'
  if dir and is_windows then
    git = 'git -C "' .. dir .. '"'
  elseif dir then
    git = "git -C '" .. dir:gsub("'", "'\\''") .. "'"
  end

  local null_device = is_windows and 'NUL' or '/dev/null'
  local handle = io.popen(git .. ' remote get-url origin 2>' .. null_device)
  if not handle then
    return nil
  end
  local url = handle:read('*a')
  handle:close()

  return M.parse_remote_url(url)
end

-- ============================================================================
-- MODULE EXPORT
-- ============================================================================

return M
