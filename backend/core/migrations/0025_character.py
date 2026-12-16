import django.db.models.deletion
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('core', '0024_security_alert'),
    ]

    operations = [
        migrations.CreateModel(
            name='Character',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('look', models.CharField(max_length=20)),
                ('name', models.CharField(blank=True, default='', max_length=40)),
                ('folder', models.CharField(blank=True, default='', max_length=500)),
                ('source', models.PositiveIntegerField(default=0)),
                ('pane_id', models.CharField(max_length=40)),
                ('busy', models.BooleanField(default=False)),
                ('created_at', models.DateTimeField(auto_now_add=True)),
                ('project', models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.CASCADE, related_name='characters', to='core.project')),
            ],
            options={'ordering': ['id']},
        ),
    ]
