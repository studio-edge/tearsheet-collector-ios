import UIKit

/// What the extension needs from the cached catalog (written by the app into the App Group as catalog.json).
struct CatalogFolder {
    let id: String
    let parentId: String?
    let name: String
    var path: String = ""
}

struct CatalogCache {
    var folders: [CatalogFolder] = []
    var tags: [String] = []

    static func load(from groupURL: URL) -> CatalogCache {
        var cache = CatalogCache()
        let url = groupURL.appendingPathComponent("catalog.json")
        guard let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return cache }
        var byId: [String: CatalogFolder] = [:]
        for case let f as [String: Any] in (object["folders"] as? [Any] ?? []) {
            guard let id = f["id"] as? String, let name = f["name"] as? String else { continue }
            byId[id] = CatalogFolder(id: id, parentId: f["parentId"] as? String, name: name)
        }
        var list: [CatalogFolder] = []
        for (_, folder) in byId {
            var parts = [folder.name]
            var parent = folder.parentId
            var guardCount = 0
            while let p = parent, let up = byId[p], guardCount < 12 {
                parts.insert(up.name, at: 0)
                parent = up.parentId
                guardCount += 1
            }
            var copy = folder
            copy.path = parts.joined(separator: " / ")
            list.append(copy)
        }
        cache.folders = list.sorted { $0.path.localizedCaseInsensitiveCompare($1.path) == .orderedAscending }
        // tags: [{name, count}], most used first as the app wrote them
        for case let t as [String: Any] in (object["tags"] as? [Any] ?? []) {
            if let name = t["name"] as? String { cache.tags.append(name) }
        }
        return cache
    }
}

/// What the user chose.
struct SaveDetails {
    var folderId: String?
    var folderPath: [String]?
    var tags: [String] = []
    var rating: Int = 0
    var notes: String = ""

    func toDictionary() -> [String: Any] {
        var d: [String: Any] = [:]
        if let id = folderId { d["folderId"] = id }
        if let p = folderPath, !p.isEmpty { d["folderPath"] = p }
        if !tags.isEmpty { d["tags"] = tags }
        if rating > 0 { d["rating"] = rating }
        let trimmed = notes.trimmingCharacters(in: .whitespacesAndNewlines)
        if !trimmed.isEmpty { d["notes"] = trimmed }
        return d
    }
}

/// "Add Details": folder, tags, stars, note. Plain system controls only (function first).
final class DetailsFormViewController: UIViewController, UITextFieldDelegate {
    var catalog: CatalogCache
    var onSave: ((SaveDetails) -> Void)?
    var onCancel: (() -> Void)?

    private var details = SaveDetails()
    private let folderButton = UIButton(type: .system)
    private let tagsField = UITextField()
    private let suggestionStack = UIStackView()
    private let stars = UISegmentedControl(items: ["0", "1", "2", "3", "4", "5"])
    private let noteView = UITextView()
    private let scroll = UIScrollView()
    private let summaryLabel = UILabel()

    init(catalog: CatalogCache, summary: String) {
        self.catalog = catalog
        super.init(nibName: nil, bundle: nil)
        summaryLabel.text = summary
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor.systemBackground

        let cancel = UIButton(type: .system)
        cancel.setTitle("Cancel", for: .normal)
        cancel.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)
        let save = UIButton(type: .system)
        save.setTitle("Save", for: .normal)
        save.titleLabel?.font = UIFont.preferredFont(forTextStyle: .headline)
        save.addTarget(self, action: #selector(saveTapped), for: .touchUpInside)
        let titleLabel = UILabel()
        titleLabel.text = "Add Details"
        titleLabel.font = UIFont.preferredFont(forTextStyle: .headline)
        titleLabel.textAlignment = .center
        let bar = UIStackView(arrangedSubviews: [cancel, titleLabel, save])
        bar.distribution = .equalSpacing
        bar.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(bar)

        scroll.translatesAutoresizingMaskIntoConstraints = false
        scroll.keyboardDismissMode = .interactive
        view.addSubview(scroll)

        summaryLabel.font = UIFont.preferredFont(forTextStyle: .footnote)
        summaryLabel.textColor = UIColor.secondaryLabel
        summaryLabel.numberOfLines = 0

        folderButton.setTitle("Folder: none (tap to choose)", for: .normal)
        folderButton.contentHorizontalAlignment = .leading
        folderButton.titleLabel?.numberOfLines = 2
        folderButton.addTarget(self, action: #selector(chooseFolder), for: .touchUpInside)

        tagsField.placeholder = "Tags, separated by commas"
        tagsField.borderStyle = .roundedRect
        tagsField.autocapitalizationType = .none
        tagsField.autocorrectionType = .no
        tagsField.delegate = self
        tagsField.addTarget(self, action: #selector(tagsChanged), for: .editingChanged)

        suggestionStack.axis = .horizontal
        suggestionStack.spacing = 6
        let suggestionScroll = UIScrollView()
        suggestionScroll.showsHorizontalScrollIndicator = false
        suggestionStack.translatesAutoresizingMaskIntoConstraints = false
        suggestionScroll.addSubview(suggestionStack)
        NSLayoutConstraint.activate([
            suggestionStack.leadingAnchor.constraint(equalTo: suggestionScroll.contentLayoutGuide.leadingAnchor),
            suggestionStack.trailingAnchor.constraint(equalTo: suggestionScroll.contentLayoutGuide.trailingAnchor),
            suggestionStack.topAnchor.constraint(equalTo: suggestionScroll.contentLayoutGuide.topAnchor),
            suggestionStack.bottomAnchor.constraint(equalTo: suggestionScroll.contentLayoutGuide.bottomAnchor),
            suggestionStack.heightAnchor.constraint(equalTo: suggestionScroll.frameLayoutGuide.heightAnchor),
            suggestionScroll.heightAnchor.constraint(equalToConstant: 34),
        ])

        stars.selectedSegmentIndex = 0

        noteView.font = UIFont.preferredFont(forTextStyle: .body)
        noteView.layer.borderWidth = 0.5
        noteView.layer.borderColor = UIColor.separator.cgColor
        noteView.layer.cornerRadius = 6
        noteView.heightAnchor.constraint(equalToConstant: 110).isActive = true

        let stack = UIStackView(arrangedSubviews: [
            summaryLabel,
            sectionLabel("Folder"), folderButton,
            sectionLabel("Tags"), tagsField, suggestionScroll,
            sectionLabel("Stars"), stars,
            sectionLabel("Note"), noteView,
        ])
        stack.axis = .vertical
        stack.spacing = 8
        stack.translatesAutoresizingMaskIntoConstraints = false
        scroll.addSubview(stack)

        NSLayoutConstraint.activate([
            bar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            bar.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            bar.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            scroll.topAnchor.constraint(equalTo: bar.bottomAnchor, constant: 8),
            scroll.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroll.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            scroll.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            stack.topAnchor.constraint(equalTo: scroll.contentLayoutGuide.topAnchor, constant: 8),
            stack.bottomAnchor.constraint(equalTo: scroll.contentLayoutGuide.bottomAnchor, constant: -16),
            stack.leadingAnchor.constraint(equalTo: scroll.frameLayoutGuide.leadingAnchor, constant: 16),
            stack.trailingAnchor.constraint(equalTo: scroll.frameLayoutGuide.trailingAnchor, constant: -16),
        ])
        tagsChanged()
    }

    private func sectionLabel(_ text: String) -> UILabel {
        let l = UILabel()
        l.text = text
        l.font = UIFont.preferredFont(forTextStyle: .subheadline)
        l.textColor = UIColor.secondaryLabel
        return l
    }

    @objc private func cancelTapped() { onCancel?() }

    @objc private func saveTapped() {
        details.tags = parsedTags()
        details.rating = max(0, stars.selectedSegmentIndex)
        details.notes = noteView.text ?? ""
        onSave?(details)
    }

    @objc private func chooseFolder() {
        let picker = FolderPickerViewController(folders: catalog.folders)
        picker.onPick = { [weak self] folder in
            guard let self = self else { return }
            if let folder = folder {
                self.details.folderId = folder.id
                self.details.folderPath = folder.path.components(separatedBy: " / ")
                self.folderButton.setTitle("Folder: " + folder.path, for: .normal)
            } else {
                self.details.folderId = nil
                self.details.folderPath = nil
                self.folderButton.setTitle("Folder: none (tap to choose)", for: .normal)
            }
        }
        present(UINavigationController(rootViewController: picker), animated: true)
    }

    private func parsedTags() -> [String] {
        let parts = (tagsField.text ?? "").split(separator: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        var seen = Set<String>()
        return parts.filter { !$0.isEmpty && seen.insert($0.lowercased()).inserted }
    }

    @objc private func tagsChanged() {
        for v in suggestionStack.arrangedSubviews { v.removeFromSuperview() }
        let text = tagsField.text ?? ""
        let token = (text.components(separatedBy: ",").last ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        let used = Set(parsedTags().map { $0.lowercased() })
        var shown = 0
        for tag in catalog.tags {
            if shown >= 10 { break }
            let lower = tag.lowercased()
            if used.contains(lower) { continue }
            if !token.isEmpty && !lower.contains(token) { continue }
            let b = UIButton(type: .system)
            b.setTitle(tag, for: .normal)
            b.layer.borderWidth = 0.5
            b.layer.borderColor = UIColor.separator.cgColor
            b.layer.cornerRadius = 8
            b.contentEdgeInsets = UIEdgeInsets(top: 4, left: 8, bottom: 4, right: 8)
            b.addTarget(self, action: #selector(suggestionTapped(_:)), for: .touchUpInside)
            suggestionStack.addArrangedSubview(b)
            shown += 1
        }
    }

    @objc private func suggestionTapped(_ sender: UIButton) {
        guard let tag = sender.title(for: .normal) else { return }
        var parts = (tagsField.text ?? "").components(separatedBy: ",").map { $0.trimmingCharacters(in: .whitespaces) }
        if !parts.isEmpty { parts.removeLast() }
        parts.append(tag)
        tagsField.text = parts.filter { !$0.isEmpty }.joined(separator: ", ") + ", "
        tagsChanged()
    }
}

/// A plain list of folder paths with a search bar.
final class FolderPickerViewController: UITableViewController, UISearchResultsUpdating {
    private let all: [CatalogFolder]
    private var shown: [CatalogFolder]
    var onPick: ((CatalogFolder?) -> Void)?

    init(folders: [CatalogFolder]) {
        all = folders
        shown = folders
        super.init(style: .plain)
    }

    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        title = "Folder"
        navigationItem.leftBarButtonItem = UIBarButtonItem(title: "No folder", style: .plain, target: self, action: #selector(noFolder))
        navigationItem.rightBarButtonItem = UIBarButtonItem(title: "Close", style: .plain, target: self, action: #selector(close))
        let search = UISearchController(searchResultsController: nil)
        search.searchResultsUpdater = self
        search.obscuresBackgroundDuringPresentation = false
        navigationItem.searchController = search
        tableView.register(UITableViewCell.self, forCellReuseIdentifier: "cell")
    }

    @objc private func noFolder() {
        onPick?(nil)
        dismiss(animated: true)
    }

    @objc private func close() { dismiss(animated: true) }

    func updateSearchResults(for searchController: UISearchController) {
        let q = (searchController.searchBar.text ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        shown = q.isEmpty ? all : all.filter { $0.path.lowercased().contains(q) }
        tableView.reloadData()
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { shown.count }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = tableView.dequeueReusableCell(withIdentifier: "cell", for: indexPath)
        cell.textLabel?.text = shown[indexPath.row].path
        cell.textLabel?.numberOfLines = 2
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        onPick?(shown[indexPath.row])
        dismiss(animated: true)
    }
}
