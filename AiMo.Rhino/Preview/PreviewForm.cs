// SPDX-FileCopyrightText: 2025-2026 ShenZhen ZhaiZhai Tech Co.,Ltd
// SPDX-License-Identifier: Apache-2.0
// 文件概述: 预览管理窗体逻辑（列表/按钮事件）。
// 评价: 结构简洁，便于扩展。
// 建议: 可补充按钮逻辑与状态禁用。
using System;
using System.Collections.Generic;
using System.Linq;
using System.Windows.Forms;

namespace AiMo.Rhino.Preview
{
    partial class PreviewForm : Form
    {
        public PreviewForm()
        {
            InitializeComponent();
            TreeViewBox.Nodes.Clear();

        }
        public void AddNode(string name)
        {
            TreeViewBox.Nodes.Add(new TreeNode(name));
        }

        public void AddNode(string name, IEnumerable<string> names)
        {
            TreeViewBox.Nodes.Add(new TreeNode(name, names.Select(x => new TreeNode(x)).ToArray()));
        }
        private void PreviewSwitch_Click(object sender, EventArgs e)
        {

        }

        private void BakeButton_Click(object sender, EventArgs e)
        {

        }
    }
}


