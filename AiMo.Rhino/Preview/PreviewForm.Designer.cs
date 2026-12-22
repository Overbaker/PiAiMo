// 文件概述: 预览窗体 Designer 代码（自动生成）。
// 评价: UI 布局清晰。
// 建议: 修改布局请使用设计器，避免覆盖。
namespace AiMo.Rhino.Preview
{
    partial class PreviewForm
    {
        /// <summary>
        /// Required designer variable.
        /// </summary>
        private System.ComponentModel.IContainer components = null;

        /// <summary>
        /// Clean up any resources being used.
        /// </summary>
        /// <param name="disposing">true if managed resources should be disposed; otherwise, false.</param>
        protected override void Dispose(bool disposing)
        {
            if (disposing && (components != null))
            {
                components.Dispose();
            }
            base.Dispose(disposing);
        }

        #region Windows Form Designer generated code

        /// <summary>
        /// Required method for Designer support - do not modify
        /// the contents of this method with the code editor.
        /// </summary>
        private void InitializeComponent()
        {
            this.TreeViewBox = new System.Windows.Forms.TreeView();
            this.BakeButton = new System.Windows.Forms.Button();
            this.PreviewSwitch = new System.Windows.Forms.Button();
            this.SuspendLayout();
            // 
            // TreeViewBox
            // 
            this.TreeViewBox.Anchor = ((System.Windows.Forms.AnchorStyles)((((System.Windows.Forms.AnchorStyles.Top | System.Windows.Forms.AnchorStyles.Bottom) 
            | System.Windows.Forms.AnchorStyles.Left) 
            | System.Windows.Forms.AnchorStyles.Right)));
            this.TreeViewBox.Location = new System.Drawing.Point(5, 5);
            this.TreeViewBox.Name = "TreeViewBox";
            this.TreeViewBox.Size = new System.Drawing.Size(375, 300);
            this.TreeViewBox.TabIndex = 1;
            // 
            // BakeButton
            // 
            this.BakeButton.Anchor = ((System.Windows.Forms.AnchorStyles)((System.Windows.Forms.AnchorStyles.Bottom | System.Windows.Forms.AnchorStyles.Right)));
            this.BakeButton.Location = new System.Drawing.Point(260, 311);
            this.BakeButton.Name = "BakeButton";
            this.BakeButton.Size = new System.Drawing.Size(120, 39);
            this.BakeButton.TabIndex = 2;
            this.BakeButton.Text = "Bake";
            this.BakeButton.UseVisualStyleBackColor = true;
            this.BakeButton.Click += new System.EventHandler(this.BakeButton_Click);
            // 
            // PreviewSwitch
            // 
            this.PreviewSwitch.Anchor = ((System.Windows.Forms.AnchorStyles)((System.Windows.Forms.AnchorStyles.Bottom | System.Windows.Forms.AnchorStyles.Left)));
            this.PreviewSwitch.Location = new System.Drawing.Point(5, 311);
            this.PreviewSwitch.Name = "PreviewSwitch";
            this.PreviewSwitch.Size = new System.Drawing.Size(120, 39);
            this.PreviewSwitch.TabIndex = 2;
            this.PreviewSwitch.Text = "On/Off";
            this.PreviewSwitch.UseVisualStyleBackColor = true;
            this.PreviewSwitch.Click += new System.EventHandler(this.PreviewSwitch_Click);
            // 
            // PreviewForm
            // 
            this.AutoScaleDimensions = new System.Drawing.SizeF(8F, 15F);
            this.AutoScaleMode = System.Windows.Forms.AutoScaleMode.Font;
            this.ClientSize = new System.Drawing.Size(382, 353);
            this.Controls.Add(this.PreviewSwitch);
            this.Controls.Add(this.BakeButton);
            this.Controls.Add(this.TreeViewBox);
            this.MinimumSize = new System.Drawing.Size(400, 400);
            this.Name = "PreviewForm";
            this.Text = "Preview";
            this.ResumeLayout(false);

        }

        #endregion

        private System.Windows.Forms.TreeView TreeViewBox;
        private System.Windows.Forms.Button BakeButton;
        private System.Windows.Forms.Button PreviewSwitch;
    }
}


