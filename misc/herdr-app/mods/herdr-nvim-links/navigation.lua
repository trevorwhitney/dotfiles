local tab = vim.env.HERDR_TAB_ID
local app = vim.env.HERDR_APP_BIN
if vim.env.HERDR_NVIM_HOST ~= "app" or not tab or not app then
	return
end

local function navigate(key)
	if vim.fn.winnr(key) ~= vim.fn.winnr() then
		if key == "l" then
			local ok, agent = pcall(require, "tw.agent")
			if ok and agent.FocusAgentOnRight() then
				return
			end
		end
		vim.cmd.wincmd(key)
	else
		vim.system({ app, "do", "herdr-nvim-links." .. key .. ":" .. tab })
	end
end

local function setup()
	for _, key in ipairs({ "h", "j", "k", "l" }) do
		local lhs = "<C-" .. key .. ">"
		local plug = "<Plug>(HerdrNavigate-" .. key .. ")"
		vim.keymap.set("n", plug, function()
			navigate(key)
		end)
		vim.keymap.set("n", lhs, plug, { desc = "Navigate Neovim splits and Herdr panes" })
		vim.keymap.set("t", lhs, "<C-\\><C-n>" .. plug, { desc = "Navigate Neovim splits and Herdr panes" })
	end
end

if vim.v.vim_did_enter == 1 then
	setup()
else
	vim.api.nvim_create_autocmd("VimEnter", { once = true, callback = setup })
	-- which-key installs the regular tw-vim-lib mappings during VeryLazy.
	vim.api.nvim_create_autocmd("User", {
		pattern = "VeryLazy",
		once = true,
		callback = function()
			vim.schedule(setup)
		end,
	})
end
