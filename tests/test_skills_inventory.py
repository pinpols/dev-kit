from __future__ import annotations

import os

from skill_helpers import make_skill_tree

from devkit.modules.skills.impact import assess_impact
from devkit.modules.skills.inventory import (
    AgentRoot,
    discover_assets,
    fingerprint_tree,
    load_roots,
)
from devkit.modules.skills.models import SourceStatus
from devkit.modules.skills.source import assess_source


def test_identical_content_across_agents_is_one_asset_with_two_sources(tmp_path):
    make_skill_tree(tmp_path / "a", "shared", body="same body\n")
    make_skill_tree(tmp_path / "b", "shared", body="same body\n")
    roots = [
        AgentRoot("AgentA", tmp_path / "a", "a"),
        AgentRoot("AgentB", tmp_path / "b", "b"),
    ]
    assets, coverage = discover_assets(roots)
    assert len(assets) == 1
    asset = assets[0]
    assert asset.agents == ["AgentA", "AgentB"]
    assert len(asset.copies) == 2
    assert len(asset.sources) == 2
    assert {item["agent"] for item in asset.sources} == {"AgentA", "AgentB"}
    assert any(entry.status == "OK" for entry in coverage)

    impact = assess_impact(asset)
    assert impact.shared is True
    assert impact.impacted_agents == ["AgentA", "AgentB"]
    assert any("同内容副本" in note for note in impact.notes)


def test_mode_change_changes_content_fingerprint(tmp_path):
    skill = make_skill_tree(tmp_path / "root", "mode")
    before = fingerprint_tree(skill)[0]
    target = skill / "notes.txt"
    os.chmod(target, 0o600)
    after = fingerprint_tree(skill)[0]
    assert before != after


def test_symlink_disables_content_fingerprint(tmp_path):
    skill = make_skill_tree(tmp_path / "root", "linked")
    outside = tmp_path / "outside.txt"
    outside.write_text("outside", encoding="utf-8")
    os.symlink(outside, skill / "link.txt")
    digest, status, error = fingerprint_tree(skill)
    assert digest is None
    assert status == "SYMLINK"
    assert "link.txt" in error

    roots = [AgentRoot("Agent", tmp_path / "root", "root")]
    assets, _ = discover_assets(roots)
    assert len(assets) == 1
    assert assets[0].content_hash is None
    assert assets[0].fingerprint_status == "SYMLINK"
    assessment = assess_source(assets[0], roots)
    assert assessment.status is SourceStatus.SUSPICIOUS
    assert assessment.symlinks == 1


def test_world_writable_skill_is_suspicious(tmp_path):
    skill = make_skill_tree(tmp_path / "root", "writable")
    os.chmod(skill, 0o777)
    roots = [AgentRoot("Agent", tmp_path / "root", "root")]
    assets, _ = discover_assets(roots)
    assessment = assess_source(assets[0], roots)
    assert assessment.status is SourceStatus.SUSPICIOUS
    assert assessment.writable_by_others is True
    assert any("world-writable" in reason for reason in assessment.reasons)


def test_frontmatter_name_mismatch_is_advisory_not_malicious(tmp_path):
    skill = make_skill_tree(tmp_path / "root", "dirname")
    (skill / "SKILL.md").write_text(
        "---\nname: another-name\n---\nbody\n", encoding="utf-8"
    )
    roots = [AgentRoot("Agent", tmp_path / "root", "root")]
    assets, _ = discover_assets(roots)
    assessment = assess_source(assets[0], roots)
    assert assessment.status is SourceStatus.ADVISORY
    assert assessment.declared_name == "another-name"
    assert any("目录名" in text for text in assessment.advisories)
    assert any("license" in text for text in assessment.advisories)


def test_source_outside_configured_roots_is_suspicious(tmp_path):
    skill = make_skill_tree(tmp_path / "root", "outside-root")
    roots = [AgentRoot("Agent", tmp_path / "other", "other")]
    (tmp_path / "other").mkdir()
    discover_assets(roots)
    # The asset is not discovered through the wrong root; construct the check
    # against a deliberately mismatched roots list instead.
    from types import SimpleNamespace

    asset = SimpleNamespace(
        canonical_path=str(skill),
        content_hash="x",
        agents=["Agent"],
        aliases=[str(skill)],
        categories=["用户目录候选"],
        copies=[str(skill)],
    )
    assessment = assess_source(asset, roots)
    assert assessment.status is SourceStatus.SUSPICIOUS
    assert any("outside configured" in reason for reason in assessment.reasons)


def test_broad_allowed_tools_is_advisory_and_git_remote_is_boolean(tmp_path):
    skill = make_skill_tree(tmp_path / "root", "broad")
    (skill / "SKILL.md").write_text(
        "---\nname: broad\nlicense: MIT\nallowed-tools: [bash, write]\n---\nbody\n",
        encoding="utf-8",
    )
    (skill / ".git").mkdir()
    (skill / ".git" / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    (skill / ".git" / "refs" / "heads").mkdir(parents=True)
    (skill / ".git" / "refs" / "heads" / "main").write_text("a" * 40 + "\n", encoding="utf-8")
    (skill / ".git" / "config").write_text(
        '[remote "origin"]\nurl = https://user:secret@example.com/repo.git\n',
        encoding="utf-8",
    )
    roots = [AgentRoot("Agent", tmp_path / "root", "root")]
    assets, _ = discover_assets(roots)
    assessment = assess_source(assets[0], roots)
    assert assessment.status is SourceStatus.ADVISORY
    assert assessment.allowed_tools == "[bash, write]"
    assert any("allowed-tools" in text for text in assessment.advisories)
    assert assessment.git_remote is True
    assert assessment.git_head == "a" * 40
    assert "secret" not in str(assessment.to_dict())


def test_load_roots_reads_toml_and_resolves_relative_paths(tmp_path):
    config = tmp_path / "agents.toml"
    config.write_text('[skills]\nAgent = [".agent/skills"]\nOther = "custom/skills"\n')
    roots = load_roots(config_path=config, user_config=tmp_path / "missing.toml")
    assert [(root.agent, root.declared) for root in roots] == [
        ("Agent", ".agent/skills"),
        ("Other", "custom/skills"),
    ]
    assert all(root.path.is_absolute() for root in roots)
