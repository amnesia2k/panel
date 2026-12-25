package tools

// Example is one command people run first, with what it does.
type Example struct {
	Command string
	What    string
}

// Tool describes one command-line tool: the package that installs it, the
// command it puts on PATH, and what the web app shows about it. Adding a
// tool means adding an entry here and its package to the options of
// catalog/tool.yaml and tool-remove.yaml (a test checks they match); its
// settings, if any, are a recipe of their own.
type Tool struct {
	ID       string
	Name     string
	Package  string
	Command  string
	Purpose  string
	About    string
	Examples []Example
	// Settings is the recipe that sets the tool up for one account
	// (catalog/git-config.yaml), "" when it needs none.
	Settings string
	// Release is the recipe that installs the official release, and
	// ReleaseMarker the file it writes with the version, for tools whose
	// distribution version is too old for what people use them with.
	Release       string
	ReleaseMarker string
	// ConfigFiles are the files the tool reads from an account's home,
	// relative to it, the main one first; the config editor opens them.
	// ConfigFolder is where it reads more (Neovim's .config/nvim): its
	// files with a ConfigExts extension are offered too, and new ones may
	// be added there.
	ConfigFiles  []string
	ConfigFolder string
	ConfigExts   []string
}

// Catalog lists the tools in the order the web app shows them.
var Catalog = []Tool{
	{ID: "curl", Name: "curl", Package: "curl", Command: "curl", ConfigFiles: []string{".curlrc"},
		Purpose: "Fetch a web address from the terminal.",
		About:   "Install scripts and health checks use it to download files and call HTTP APIs.",
		Examples: []Example{
			{"curl -I https://example.com", "Show only the response headers"},
			{"curl -fsSLO https://example.com/file.tar.gz", "Download a file, failing on HTTP errors"},
		}},
	{ID: "wget", Name: "wget", Package: "wget", Command: "wget", ConfigFiles: []string{".wgetrc"},
		Purpose: "Download files, resuming where a download stopped.",
		About:   "Handy for big downloads over a shaky connection, and some install guides expect it.",
		Examples: []Example{
			{"wget https://example.com/file.iso", "Download a file into this folder"},
			{"wget -c https://example.com/file.iso", "Carry on with a download that stopped"},
		}},
	{ID: "git", Name: "Git", Package: "git", Command: "git", Settings: "git-config", ConfigFiles: []string{".gitconfig"},
		Purpose: "Version control: clone and update code.",
		About:   "Deploys pull your app's code with it. Panel's own app deploys need it.",
		Examples: []Example{
			{"git clone https://github.com/user/repo.git", "Copy a repository to this server"},
			{"git pull", "Fetch and merge the newest commits"},
			{"git log --oneline -10", "The last ten commits"},
		}},
	{ID: "unzip", Name: "unzip", Package: "unzip", Command: "unzip",
		Purpose: "Open .zip archives.",
		About:   "Many downloads and build artifacts come zipped; installers like Bun's need it.",
		Examples: []Example{
			{"unzip site.zip -d site", "Extract into the folder site"},
			{"unzip -l site.zip", "List what is inside without extracting"},
		}},
	{ID: "zip", Name: "zip", Package: "zip", Command: "zip",
		Purpose: "Make .zip archives.",
		About:   "For sending a folder to someone on Windows, or a quick backup.",
		Examples: []Example{
			{"zip -r backup.zip folder", "Zip a folder and everything in it"},
		}},
	{ID: "htop", Name: "htop", Package: "htop", Command: "htop", Settings: "htop-config", ConfigFiles: []string{".config/htop/htoprc"},
		Purpose: "See what is using the CPU and memory, live.",
		About:   "A friendlier top: sort by CPU or memory, search, and stop a process with F9.",
		Examples: []Example{
			{"htop", "Open it; press q to quit"},
			{"htop -u www-data", "Only one account's processes"},
		}},
	{ID: "jq", Name: "jq", Package: "jq", Command: "jq",
		Purpose: "Read and filter JSON in the terminal.",
		About:   "Pretty-prints API responses and pulls single values out of them for scripts.",
		Examples: []Example{
			{"curl -s https://api.github.com | jq .", "Pretty-print JSON"},
			{"jq -r '.version' package.json", "Print one field"},
		}},
	{ID: "ncdu", Name: "ncdu", Package: "ncdu", Command: "ncdu",
		Purpose: "Find what is filling the disk.",
		About:   "Walks a folder and lists what takes the most space, so you can delete the right thing.",
		Examples: []Example{
			{"sudo ncdu -x /", "Scan the whole disk, staying on it"},
			{"ncdu ~", "Scan your home folder"},
		}},
	{ID: "rsync", Name: "rsync", Package: "rsync", Command: "rsync",
		Purpose: "Copy folders, sending only what changed.",
		About:   "The usual way to move a site or backup between servers; a second run is quick.",
		Examples: []Example{
			{"rsync -av site/ user@other:/var/www/site/", "Copy a folder to another server"},
			{"rsync -av --dry-run src/ dest/", "Show what would be copied, copying nothing"},
		}},
	{ID: "tmux", Name: "tmux", Package: "tmux", Command: "tmux", Settings: "tmux-config", ConfigFiles: []string{".tmux.conf"},
		Purpose: "Keep terminal sessions running after you disconnect.",
		About:   "Start a long job inside tmux and it carries on when your SSH connection drops.",
		Examples: []Example{
			{"tmux new -s work", "Start a session named work"},
			{"tmux attach -t work", "Go back to it after reconnecting"},
			{"tmux ls", "List sessions"},
		}},
	{ID: "vim", Name: "Vim", Package: "vim", Command: "vim", Settings: "vim-config", ConfigFiles: []string{".vimrc"},
		Purpose: "A text editor that runs in the terminal.",
		About:   "The full Vim. Most servers ship only a small vi; this adds syntax colours and more.",
		Examples: []Example{
			{"vim file.txt", "Open a file; type :wq to save and quit, :q! to quit without saving"},
		}},
	{ID: "neovim", Name: "Neovim", Package: "neovim", Command: "nvim", Settings: "nvim-config",
		ConfigFiles: []string{".config/nvim/init.lua"}, ConfigFolder: ".config/nvim", ConfigExts: []string{".lua", ".vim"},
		Release: "neovim-release", ReleaseMarker: "/opt/nvim/PANEL_VERSION",
		Purpose: "A modern take on Vim.",
		About:   "Vim's keys with better defaults and plugins. Distributions ship old versions (Ubuntu 24.04 has 0.9.5); starter configs like kickstart.nvim and LazyVim need the official release.",
		Examples: []Example{
			{"nvim file.txt", "Open a file; :wq saves and quits"},
			{"nvim --version", "Check which version you have"},
		}},
	{ID: "tree", Name: "tree", Package: "tree", Command: "tree",
		Purpose: "Show a folder's contents as a tree.",
		About:   "A quick look at how a project or a site's folder is laid out.",
		Examples: []Example{
			{"tree -L 2", "Two levels deep from here"},
		}},
	{ID: "ripgrep", Name: "ripgrep", Package: "ripgrep", Command: "rg",
		Purpose: "Search inside files, fast.",
		About:   "Like grep -r but much faster, and it skips what .gitignore ignores.",
		Examples: []Example{
			{"rg 'DATABASE_URL'", "Find a word in every file below here"},
			{"rg -i error /var/log/nginx", "Case-insensitive search in one folder"},
		}},
	{ID: "fzf", Name: "fzf", Package: "fzf", Command: "fzf",
		Purpose: "Pick files and past commands by typing a few letters.",
		About:   "A fuzzy finder for the terminal; it can also search your shell history.",
		Examples: []Example{
			{"vim $(fzf)", "Choose a file to open"},
		}},
}

// Find returns the tool with this id.
func Find(id string) (Tool, bool) {
	for _, t := range Catalog {
		if t.ID == id {
			return t, true
		}
	}
	return Tool{}, false
}
